// Loopback-only request guards.
//
// The server binds to 127.0.0.1, but that alone doesn't stop a malicious web page from
// reaching it through DNS rebinding: the page's own domain is re-pointed to 127.0.0.1, so
// the browser treats requests as same-origin (no CORS check applies) while still sending
// the attacker's domain in the `Host` header. Rejecting any non-loopback `Host` closes that.

use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

/// Browser origins allowed by CORS — exact matches only (a prefix check would also accept
/// e.g. `http://localhost.evil.example`). The Tauri webview uses `tauri://localhost` on
/// macOS/Linux and `http(s)://tauri.localhost` on Windows; the dev origin matches `devUrl`
/// in `src-tauri/tauri.conf.json` / `server.port` in `vite.config.ts`.
pub const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5180",
    "http://127.0.0.1:5180",
];

/// True when the request's `Host` header names a loopback host (any port).
pub fn is_loopback_host(headers: &HeaderMap) -> bool {
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(host_is_loopback)
}

fn host_is_loopback(host_header: &str) -> bool {
    let host = if let Some(rest) = host_header.strip_prefix('[') {
        // IPv6 literal: "[::1]:3335"
        rest.split(']').next().unwrap_or("")
    } else {
        host_header.split(':').next().unwrap_or("")
    };
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1"
}

/// Middleware rejecting every request whose `Host` is not loopback (DNS-rebinding guard).
pub async fn require_loopback_host(request: Request, next: Next) -> Response {
    if !is_loopback_host(request.headers()) {
        return (StatusCode::FORBIDDEN, "host not allowed").into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::host_is_loopback;

    #[test]
    fn accepts_loopback_hosts_with_or_without_port() {
        for host in ["localhost", "localhost:3335", "LOCALHOST:3335", "127.0.0.1:3335", "[::1]:3335", "[::1]"] {
            assert!(host_is_loopback(host), "{host} should be accepted");
        }
    }

    #[test]
    fn rejects_rebinding_and_lookalike_hosts() {
        for host in ["evil.example:3335", "localhost.evil.example", "127.0.0.2:3335", "[::2]:3335", ""] {
            assert!(!host_is_loopback(host), "{host} should be rejected");
        }
    }
}
