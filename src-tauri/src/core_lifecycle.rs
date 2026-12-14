//! Lifecycle of the bundled `elodyne-core` sidecar: replace one a previous run left behind,
//! wait until the new one answers, and stop it cleanly on exit.
//!
//! Talks to the sidecar over loopback with a minimal HTTP/1.1 request on a plain `TcpStream`
//! (no extra dependency): the requests carry no `Origin`, so the sidecar's guards let them in.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// Same variable and default the sidecar reads.
const PORT_ENV: &str = "ELODYNE_PORT";
const DEFAULT_PORT: u16 = 3335;

/// Connect / read / write limit of one request to the sidecar.
const IO_TIMEOUT: Duration = Duration::from_millis(800);
const POLL_EVERY: Duration = Duration::from_millis(100);
/// How long a sidecar from an earlier run gets to stop when the app starts.
const STALE_STOP_TIMEOUT: Duration = Duration::from_secs(6);
/// How long the sidecar gets to end its terminals and exit when the app quits.
pub const EXIT_STOP_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a freshly launched sidecar gets to answer `/api/v1/health`.
pub const READY_TIMEOUT: Duration = Duration::from_secs(20);

const HEALTH_PATH: &str = "/api/v1/health";
const SHUTDOWN_PATH: &str = "/api/v1/admin/shutdown";
/// Name of the bundled binary on Windows, for the last-resort kill of a sidecar too old to know
/// the shutdown endpoint.
#[cfg(windows)]
const SIDECAR_IMAGE: &str = "elodyne-core.exe";

/// The port the sidecar listens on (`ELODYNE_PORT`, default 3335).
pub fn port() -> u16 {
    std::env::var(PORT_ENV)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn address(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

/// Status code and body of one request; `None` when nobody answered like an HTTP server.
fn request(port: u16, method: &str, path: &str) -> Option<(u16, String)> {
    let mut stream = TcpStream::connect_timeout(&address(port), IO_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(IO_TIMEOUT)).ok()?;
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let mut raw = Vec::new();
    // A read timeout after some bytes still leaves a usable answer.
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw).into_owned();
    let status = text.lines().next()?.split_whitespace().nth(1)?.parse().ok()?;
    let body = text.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default();
    Some((status, body))
}

fn port_in_use(port: u16) -> bool {
    TcpStream::connect_timeout(&address(port), IO_TIMEOUT).is_ok()
}

/// True when what listens on the port is an Elodyne sidecar.
fn is_elodyne_core(port: u16) -> bool {
    request(port, "GET", HEALTH_PATH)
        .is_some_and(|(status, body)| status == 200 && body.contains("\"status\"") && body.contains("\"version\""))
}

/// True once the sidecar answers its health check.
pub fn is_ready(port: u16) -> bool {
    is_elodyne_core(port)
}

fn wait_until(timeout: Duration, mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if done() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(POLL_EVERY);
    }
}

/// Asks the sidecar to stop and waits until its port is free. False when it did not stop in time
/// (or was too old to know the endpoint).
pub fn request_stop(port: u16, timeout: Duration) -> bool {
    let accepted = request(port, "POST", SHUTDOWN_PATH).is_some_and(|(status, _)| status == 202);
    if !accepted {
        return false;
    }
    wait_until(timeout, || !port_in_use(port))
}

/// Makes sure the port is free before launching the sidecar. A sidecar left by an earlier run
/// (the app was killed, updated, crashed) is stopped; anything else on the port is an error the
/// caller shows, since a second server could never bind it.
pub fn free_port(port: u16) -> Result<(), String> {
    if !port_in_use(port) {
        return Ok(());
    }
    if !is_elodyne_core(port) {
        return Err(format!(
            "el puerto {port} está ocupado por otro programa; ciérralo o cambia ELODYNE_PORT"
        ));
    }
    eprintln!("[elodyne] a sidecar from an earlier run is still on port {port}; stopping it");
    if request_stop(port, STALE_STOP_TIMEOUT) {
        return Ok(());
    }
    // Versions before the shutdown endpoint answer 404/405: end that process by name.
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/IM", SIDECAR_IMAGE])
            .output();
        if wait_until(STALE_STOP_TIMEOUT, || !port_in_use(port)) {
            return Ok(());
        }
    }
    Err(format!(
        "un servidor anterior sigue usando el puerto {port} y no se pudo detener"
    ))
}

/// Waits until the sidecar answers its health check; false when it never did.
pub fn wait_ready(port: u16, timeout: Duration) -> bool {
    wait_until(timeout, || is_ready(port))
}
