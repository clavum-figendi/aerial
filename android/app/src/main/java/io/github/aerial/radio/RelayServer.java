package io.github.aerial.radio;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Loopback-only HTTP relay: GET|POST http://127.0.0.1:{port}/{token}/?url={encoded target}.
 * Streams the upstream response back with permissive CORS so the WebView can analyse audio and
 * read APIs that do not send CORS headers. The random token keeps other local apps out.
 */
final class RelayServer implements Runnable {

    private static final String[] FORWARDED = { "accept", "content-type", "icy-metadata", "authorization", "range" };
    private static final String CORS =
        "Access-Control-Allow-Origin: *\r\n" +
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
        "Access-Control-Allow-Headers: *\r\n" +
        "Access-Control-Expose-Headers: *\r\n" +
        "Access-Control-Allow-Private-Network: true\r\n" +
        "Access-Control-Max-Age: 86400\r\n";
    private static final int MAX_REDIRECTS = 6;

    private final ServerSocket server;
    private final String prefix = "/" + UUID.randomUUID().toString().replace("-", "") + "/";
    private final ExecutorService pool = Executors.newCachedThreadPool();

    RelayServer() throws IOException {
        server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        Thread acceptor = new Thread(this, "aerial-relay");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    String base() {
        return "http://127.0.0.1:" + server.getLocalPort() + prefix + "?url=";
    }

    void close() {
        try {
            server.close();
        } catch (IOException ignored) {}
        pool.shutdownNow();
    }

    @Override
    public void run() {
        while (!server.isClosed()) {
            try {
                Socket socket = server.accept();
                pool.execute(() -> handle(socket));
            } catch (IOException e) {
                if (server.isClosed()) return;
            }
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream(128);
        for (int b; (b = in.read()) != -1 && b != '\n';) if (b != '\r') line.write(b);
        return line.toString("ISO-8859-1");
    }

    private static void respond(OutputStream out, String status, String extraHeaders) throws IOException {
        out.write(
            ("HTTP/1.1 " + status + "\r\n" + CORS + extraHeaders + "Cache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(
                    StandardCharsets.ISO_8859_1
                )
        );
    }

    private void handle(Socket socket) {
        HttpURLConnection upstream = null;
        try (Socket s = socket; InputStream in = new BufferedInputStream(s.getInputStream()); OutputStream out = s.getOutputStream()) {
            String[] request = readLine(in).split(" ");
            Map<String, String> headers = new HashMap<>();
            for (String line; !(line = readLine(in)).isEmpty();) {
                int colon = line.indexOf(':');
                if (colon > 0) headers.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
            }
            if (request.length < 2 || !request[1].startsWith(prefix)) {
                respond(out, "403 Forbidden", "Content-Length: 0\r\n");
                return;
            }
            String method = request[0];
            if ("OPTIONS".equals(method)) {
                respond(out, "204 No Content", "");
                return;
            }
            int q = request[1].indexOf("url=");
            if (q < 0) {
                respond(out, "400 Bad Request", "Content-Length: 0\r\n");
                return;
            }
            String target = URLDecoder.decode(request[1].substring(q + 4), "UTF-8");

            byte[] body = null;
            String length = headers.get("content-length");
            if (length != null) {
                body = new byte[Integer.parseInt(length)];
                for (int off = 0, n; off < body.length && (n = in.read(body, off, body.length - off)) != -1;) off += n;
            }

            int code = 0;
            for (int hop = 0; hop < MAX_REDIRECTS; hop++) {
                upstream = (HttpURLConnection) new URL(target).openConnection();
                upstream.setInstanceFollowRedirects(false);
                upstream.setConnectTimeout(15000);
                upstream.setReadTimeout(30000);
                upstream.setRequestMethod(method);
                upstream.setRequestProperty("User-Agent", "Aerial/1.0 (Android)");
                for (String name : FORWARDED) {
                    String value = headers.get(name);
                    if (value != null) upstream.setRequestProperty(name, value);
                }
                if (body != null) {
                    upstream.setDoOutput(true);
                    upstream.setFixedLengthStreamingMode(body.length);
                    try (OutputStream up = upstream.getOutputStream()) {
                        up.write(body);
                    }
                }
                code = upstream.getResponseCode();
                String location = upstream.getHeaderField("Location");
                if (code < 300 || code >= 400 || location == null) break;
                target = new URL(new URL(target), location).toString();
                upstream.disconnect();
            }

            StringBuilder extra = new StringBuilder();
            for (Map.Entry<String, List<String>> header : upstream.getHeaderFields().entrySet()) {
                String name = header.getKey();
                if (name == null || header.getValue().isEmpty()) continue;
                String lower = name.toLowerCase(Locale.ROOT);
                if (lower.equals("content-type") || lower.equals("content-range") || lower.equals("accept-ranges") || lower.startsWith("icy-")) {
                    extra.append(name).append(": ").append(header.getValue().get(0)).append("\r\n");
                }
            }
            respond(out, code + " " + (upstream.getResponseMessage() == null ? "OK" : upstream.getResponseMessage()), extra.toString());

            try (InputStream from = code >= 400 ? upstream.getErrorStream() : upstream.getInputStream()) {
                if (from == null) return;
                byte[] buffer = new byte[16384];
                for (int n; (n = from.read(buffer)) != -1;) {
                    out.write(buffer, 0, n);
                    out.flush();
                }
            }
        } catch (IOException | RuntimeException ignored) {
            // Client went away or upstream failed; the WebView surfaces this as a media/network error.
        } finally {
            if (upstream != null) upstream.disconnect();
        }
    }
}
