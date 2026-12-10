# 手元の Mac から HTTPS で配信し、同じネットワークのスマホで試すためのスクリプト。
# 使い方: python3 serve_https.py <待ち受けるIPアドレス> [ポート]
#   例: python3 serve_https.py 192.168.0.10
# 事前に、そのIPアドレス用の自己署名証明書を .cert/ に作っておく（README 参照）。
import http.server, ssl, os, sys

if len(sys.argv) < 2:
    sys.exit("使い方: python3 serve_https.py <待ち受けるIPアドレス> [ポート]")
host = sys.argv[1]
port = int(sys.argv[2]) if len(sys.argv) > 2 else 8443
os.chdir(os.path.dirname(os.path.abspath(__file__)))
httpd = http.server.ThreadingHTTPServer((host, port), http.server.SimpleHTTPRequestHandler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(".cert/cert.pem", ".cert/key.pem")
httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
print(f"https://{host}:{port}/")
httpd.serve_forever()
