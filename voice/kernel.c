/*
 * clang --target=wasm32 -O3 -msimd128 -ffreestanding -ffp-contract=off -c kernel.c -o /tmp/hifigan-kernel.o
 * rust-lld -flavor wasm --no-entry --export=accumulate --export=__heap_base \
 *   --export-memory --strip-all /tmp/hifigan-kernel.o -o /tmp/hifigan-kernel.wasm
 * Embed the resulting WASM as base64 in engine.js.
 */
#include <wasm_simd128.h>

// Every source and the destination have room for length floats, a multiple of 16.
void accumulate(unsigned count, const float *const *sources, const float *weights,
                float *output, unsigned length) {
    for (unsigned t = 0; t < length; t += 16) {
        v128_t sum0 = wasm_v128_load(output + t);
        v128_t sum1 = wasm_v128_load(output + t + 4);
        v128_t sum2 = wasm_v128_load(output + t + 8);
        v128_t sum3 = wasm_v128_load(output + t + 12);
        for (unsigned term = 0; term < count; ++term) {
            v128_t weight = wasm_f32x4_splat(weights[term]);
            const float *source = sources[term] + t;
            sum0 = wasm_f32x4_add(sum0, wasm_f32x4_mul(weight, wasm_v128_load(source)));
            sum1 = wasm_f32x4_add(sum1, wasm_f32x4_mul(weight, wasm_v128_load(source + 4)));
            sum2 = wasm_f32x4_add(sum2, wasm_f32x4_mul(weight, wasm_v128_load(source + 8)));
            sum3 = wasm_f32x4_add(sum3, wasm_f32x4_mul(weight, wasm_v128_load(source + 12)));
        }
        wasm_v128_store(output + t, sum0);
        wasm_v128_store(output + t + 4, sum1);
        wasm_v128_store(output + t + 8, sum2);
        wasm_v128_store(output + t + 12, sum3);
    }
}
