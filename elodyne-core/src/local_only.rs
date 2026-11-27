// Request guards: who may talk to the server.
//
// The server binds to 127.0.0.1, but that alone doesn't stop a malicious web page from
// reaching it:
// - DNS rebinding: the page's own domain is re-pointed to 127.0.0.1, so the browser treats
//   requests as same-origin (no CORS check applies) while still sending the attacker's
//   domain in the `Host` header. Rejecting any non-loopback `Host` closes that.
// - Cross-site requests: CORS only hides the *answer* from a foreign page; the request still
//   runs. A `POST` without a preflight (`fetch(..., {mode: "no-cors"})`) could wipe the data,
//   and a WebSocket handshake is not subject to CORS at all (it would open a terminal).
//   Browsers always say where such a request comes from in `Origin`, so any request that
//   carries an `Origin` other than the app's own is refused, whatever the method or route.
//   Agents, `curl` and the hooks send no `Origin` and are not affected.

use std::sync::OnceLock;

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

/// Environment variable with more allowed origins, comma separated. For development and tests
/// that serve the app from another port (e.g. `http://localhost:5183`); never set in production.
pub const EXTRA_ORIGINS_ENV: &str = "ELODYNE_ALLOWED_ORIGINS";

/// Every origin the app may use: the fixed list plus the ones from `EXTRA_ORIGINS_ENV`.
pub fn allowed_origins() -> &'static [String] {
    static ORIGINS: OnceLock<Vec<String>> = OnceLock::new();
    ORIGINS.get_or_init(|| {
        let extra = std::env::var(EXTRA_ORIGINS_ENV).unwrap_or_default();
        ALLOWED_ORIGINS.iter().map(|o| (*o).to_string())
            .chain(extra.split(',').map(str::trim).filter(|o| !o.is_empty() && *o != "null").map(str::to_string))
            .collect()
    })
}

/// True when the request has no `Origin` (not a browser: agents, hooks, curl) or its `Origin`
/// is one of the app's own. `Origin: null` (sandboxed frames, local files) is not.
pub fn origin_allowed(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return true };
    origin.to_str().is_ok_and(|o| allowed_origins().iter().any(|a| a == o))
}

/// Middleware refusing every request that comes from a foreign web page (any method, any route,
/// WebSocket handshakes included).
pub async fn require_allowed_origin(request: Request, next: Next) -> Response {
    if !origin_allowed(request.headers()) {
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    next.run(request).await
}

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
    use super::{host_is_loopback, origin_allowed, require_allowed_origin, require_loopback_host};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::middleware;
    use axum::routing::{get, post};
    use axum::Router;
    use tower::ServiceExt;

    /// The same layering as `main.rs`: the host guard outside, the origin guard inside.
    fn app() -> Router {
        Router::new()
            .route("/read", get(|| async { "ok" }))
            .route("/wipe", post(|| async { "wiped" }))
            .layer(middleware::from_fn(require_allowed_origin))
            .layer(middleware::from_fn(require_loopback_host))
    }

    async fn status(method: &str, path: &str, headers: &[(&str, &str)]) -> StatusCode {
        let mut req = Request::builder().method(method).uri(path).header("host", "localhost:3335");
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        app().oneshot(req.body(Body::empty()).unwrap()).await.unwrap().status()
    }

    #[tokio::test]
    async fn a_foreign_web_page_cannot_reach_any_route() {
        // A simple cross-site POST (no preflight) and a read, from a page that is not the app.
        assert_eq!(status("POST", "/wipe", &[("origin", "https://evil.example")]).await, StatusCode::FORBIDDEN);
        assert_eq!(status("GET", "/read", &[("origin", "https://evil.example")]).await, StatusCode::FORBIDDEN);
        assert_eq!(status("POST", "/wipe", &[("origin", "null")]).await, StatusCode::FORBIDDEN);
        // A page on localhost with another port is still another page.
        assert_eq!(status("POST", "/wipe", &[("origin", "http://localhost:9999")]).await, StatusCode::FORBIDDEN);
        assert_eq!(status("POST", "/wipe", &[("origin", "http://localhost:5180.evil.example")]).await, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn the_app_agents_and_hooks_still_get_through() {
        for origin in ["tauri://localhost", "http://tauri.localhost", "http://localhost:5180", "http://127.0.0.1:5180"] {
            assert_eq!(status("POST", "/wipe", &[("origin", origin)]).await, StatusCode::OK, "{origin}");
        }
        // No Origin: Claude Code's MCP client, the SessionStart hook, curl.
        assert_eq!(status("POST", "/wipe", &[]).await, StatusCode::OK);
        assert_eq!(status("GET", "/read", &[]).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn the_host_guard_still_applies() {
        let req = Request::builder().uri("/read").header("host", "evil.example:3335").body(Body::empty()).unwrap();
        assert_eq!(app().oneshot(req).await.unwrap().status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn origin_comparison_is_exact() {
        let with = |o: &str| {
            let mut h = axum::http::HeaderMap::new();
            h.insert("origin", o.parse().unwrap());
            h
        };
        assert!(origin_allowed(&axum::http::HeaderMap::new()));
        assert!(origin_allowed(&with("tauri://localhost")));
        assert!(!origin_allowed(&with("tauri://localhost.evil.example")));
        assert!(!origin_allowed(&with("")));
    }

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
