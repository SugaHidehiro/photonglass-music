(function () {
    "use strict";

    const KERNEL_BASE64 = "AGFzbQEAAAABCQFgBX9/f39/AAMCAQAFAwEAAgYPAn8BQYCIBAt/AEGAiAQLByUDBm1lbW9yeQIACmFjY3VtdWxhdGUAAAtfX2hlYXBfYmFzZQMBCvUBAfIBBQN/BHsDfwF7AX8CQCAERQ0AIABFDQBBACEFA0AgAyAFQQJ0IgZqIgf9AAAwIQggB/0AACAhCSAH/QAAECEKIAf9AAAAIQsgAiEMIAEhDSAAIQ4DQCAIIAz9CQIAIg8gDSgCACAGaiIQ/QAAMP3mAf3kASEIIAkgDyAQ/QAAIP3mAf3kASEJIAogDyAQ/QAAEP3mAf3kASEKIAsgDyAQ/QAAAP3mAf3kASELIAxBBGohDCANQQRqIQ0gDkF/aiIODQALIAcgCP0LADAgByAJ/QsAICAHIAr9CwAQIAcgC/0LAAAgBUEQaiIFIARJDQALCws=";
    const rates = [8, 8, 2, 2];
    const dilations = [1, 3, 5];
    const roundTime = length => Math.ceil(length / 16) * 16;

    async function createEngine(metaObject, weightsArrayBuffer) {
        const binary = Uint8Array.from(atob(KERNEL_BASE64), char => char.charCodeAt(0));
        const { instance } = await WebAssembly.instantiate(binary);
        const { accumulate, memory, __heap_base: heapBase } = instance.exports;
        const modelBase = heapBase.value;
        const workspaceBase = modelBase + weightsArrayBuffer.byteLength;

        function ensureMemory(bytes) {
            const pages = Math.ceil((bytes - memory.buffer.byteLength) / 65536);
            if (pages > 0) memory.grow(pages);
        }

        ensureMemory(workspaceBase);
        new Uint8Array(memory.buffer, modelBase, weightsArrayBuffer.byteLength)
            .set(new Uint8Array(weightsArrayBuffer));

        function convLayer(name, dilation = 1) {
            const { weight, bias } = metaObject.layers[name];
            const [output, input, kernel] = weight.shape;
            return {
                input, output, kernel, dilation,
                pad: (kernel - 1) * dilation / 2,
                weights: modelBase + weight.offset,
                bias: new Float32Array(weightsArrayBuffer, bias.offset, output).slice(),
            };
        }

        function upLayer(index, rate) {
            const { weight, bias } = metaObject.layers[`ups.${index}`];
            const [input, output, kernel] = weight.shape;
            const pad = (kernel - rate) / 2;
            const weights = modelBase + weight.offset;
            const raw = new Float32Array(weightsArrayBuffer, weight.offset, input * output * kernel);
            const packed = new Float32Array(memory.buffer, weights, raw.length);
            const shifts = new Int32Array(rate);
            let position = 0;
            for (let out = 0; out < output; out++) {
                for (let phase = 0; phase < rate; phase++) {
                    const k = (phase + pad) % rate;
                    shifts[phase] = (phase + pad - k) / rate;
                    for (let ch = 0; ch < input; ch++) {
                        const start = (ch * output + out) * kernel;
                        packed[position++] = raw[start + k];
                        packed[position++] = raw[start + k + rate];
                    }
                }
            }
            return {
                input, output, rate, shifts, weights,
                bias: new Float32Array(weightsArrayBuffer, bias.offset, output).slice(),
            };
        }

        const pre = convLayer("conv_pre");
        const post = convLayer("conv_post");
        const stages = rates.map((rate, index) => ({
            up: upLayer(index, rate),
            branches: Array.from({ length: 3 }, (_, branch) => {
                const name = `resblocks.${index * 3 + branch}`;
                return dilations.map((dilation, step) => [
                    convLayer(`${name}.convs1.${step}`, dilation),
                    convLayer(`${name}.convs2.${step}`),
                ]);
            }),
        }));

        let capacity = 0;
        let signal, branch, sum, convolved, padded, pointers, phases;

        function reserve(T) {
            if (T <= capacity) return;
            let size = pre.output * roundTime(T);
            let paddedSize = pre.input * (roundTime(T) + 2 * pre.pad);
            let pointerCount = pre.input * pre.kernel;
            let phaseSize = 0;
            let length = T;
            for (const { up, branches } of stages) {
                const stride = roundTime(length);
                paddedSize = Math.max(paddedSize, up.input * (stride + 2));
                pointerCount = Math.max(pointerCount, up.rate * up.input * 2);
                phaseSize = Math.max(phaseSize, up.rate * stride);
                length *= up.rate;
                size = Math.max(size, up.output * roundTime(length));
                for (const residual of branches) {
                    for (const pair of residual) {
                        for (const layer of pair) {
                            paddedSize = Math.max(paddedSize,
                                layer.input * (roundTime(length) + 2 * layer.pad));
                            pointerCount = Math.max(pointerCount, layer.input * layer.kernel);
                        }
                    }
                }
            }
            paddedSize = Math.max(paddedSize, post.input * (roundTime(length) + 2 * post.pad));
            pointerCount = Math.max(pointerCount, post.input * post.kernel);

            ensureMemory(workspaceBase + 4 * (4 * size + paddedSize + pointerCount + phaseSize));
            let offset = workspaceBase;
            function allocate(Type, count) {
                const view = new Type(memory.buffer, offset, count);
                offset += view.byteLength;
                return view;
            }
            signal = allocate(Float32Array, size);
            branch = allocate(Float32Array, size);
            sum = allocate(Float32Array, size);
            convolved = allocate(Float32Array, size);
            padded = allocate(Float32Array, paddedSize);
            pointers = allocate(Uint32Array, pointerCount);
            phases = allocate(Float32Array, phaseSize);
            capacity = T;
        }

        function padInput(input, channels, length, inputStride, pad, slope) {
            const stride = roundTime(length) + 2 * pad;
            for (let ch = 0; ch < channels; ch++) {
                const start = ch * stride;
                const first = start + pad;
                const source = ch * inputStride;
                padded.fill(0, start, first);
                for (let t = 0; t < length; t++) {
                    const value = input[source + t];
                    padded[first + t] = value > 0 ? value : value * slope;
                }
                padded.fill(0, first + length, start + stride);
            }
            return stride;
        }

        function conv(layer, input, output, length, inputStride, slope) {
            const stride = roundTime(length);
            const paddedStride = padInput(input, layer.input, length, inputStride, layer.pad, slope);
            const terms = layer.input * layer.kernel;
            let term = 0;
            for (let ch = 0; ch < layer.input; ch++) {
                const row = padded.byteOffset + 4 * ch * paddedStride;
                for (let k = 0; k < layer.kernel; k++) {
                    pointers[term++] = row + 4 * k * layer.dilation;
                }
            }
            for (let ch = 0; ch < layer.output; ch++) {
                const start = ch * stride;
                output.fill(0, start, start + stride);
                accumulate(terms, pointers.byteOffset, layer.weights + 4 * ch * terms,
                    output.byteOffset + 4 * start, stride);
                const bias = layer.bias[ch];
                for (let t = start; t < start + length; t++) output[t] += bias;
            }
        }

        function upsample(layer, length) {
            const { rate, input, output, weights, bias, shifts } = layer;
            const stride = roundTime(length);
            const outStride = roundTime(length * rate);
            const paddedStride = padInput(signal, input, length, stride, 1, 0.1);
            const terms = input * 2;
            let term = 0;
            // At output time t * rate + phase, the two taps read t + shift and t + shift - 1.
            for (let phase = 0; phase < rate; phase++) {
                for (let ch = 0; ch < input; ch++) {
                    const row = padded.byteOffset + 4 * (ch * paddedStride + shifts[phase]);
                    pointers[term++] = row + 4;
                    pointers[term++] = row;
                }
            }
            for (let ch = 0; ch < output; ch++) {
                phases.fill(0, 0, rate * stride);
                for (let phase = 0; phase < rate; phase++) {
                    accumulate(terms, pointers.byteOffset + 4 * phase * terms,
                        weights + 4 * (ch * rate + phase) * terms,
                        phases.byteOffset + 4 * phase * stride, stride);
                }
                let dest = ch * outStride;
                for (let t = 0; t < length; t++) {
                    for (let phase = 0; phase < rate; phase++) {
                        signal[dest++] = phases[phase * stride + t] + bias[ch];
                    }
                }
                signal.fill(0, dest, (ch + 1) * outStride);
            }
        }

        function generate(length) {
            for (const { up, branches } of stages) {
                upsample(up, length);
                length *= up.rate;
                const stride = roundTime(length);
                const size = up.output * stride;
                sum.fill(0, 0, size);
                for (const residual of branches) {
                    for (let i = 0; i < size; i++) branch[i] = signal[i];
                    for (const [first, second] of residual) {
                        conv(first, branch, convolved, length, stride, 0.1);
                        conv(second, convolved, convolved, length, stride, 0.1);
                        for (let i = 0; i < size; i++) branch[i] += convolved[i];
                    }
                    for (let i = 0; i < size; i++) sum[i] += branch[i];
                }
                for (let i = 0; i < size; i++) signal[i] = sum[i] / branches.length;
            }
            conv(post, signal, convolved, length, roundTime(length), 0.01);
            const result = new Float32Array(length);
            for (let t = 0; t < length; t++) result[t] = Math.tanh(convolved[t]);
            return result;
        }

        function checkInput(x, T, channels) {
            if (!Number.isSafeInteger(T) || T < 1 || !(x instanceof Float32Array) ||
                x.length !== channels * T) {
                throw new TypeError(`Expected a Float32Array with ${channels} rows and T columns`);
            }
            reserve(T);
        }

        return {
            fromInner(x, T) {
                checkInput(x, T, pre.output);
                const stride = roundTime(T);
                for (let ch = 0; ch < pre.output; ch++) {
                    for (let t = 0; t < T; t++) signal[ch * stride + t] = x[ch * T + t];
                }
                return generate(T);
            },
            fromMel(x, T) {
                checkInput(x, T, pre.input);
                conv(pre, x, signal, T, T, 1);
                return generate(T);
            },
        };
    }

    if (typeof module === "object" && module.exports) {
        module.exports = { createEngine };
    } else {
        globalThis.createEngine = createEngine;
    }
})();
