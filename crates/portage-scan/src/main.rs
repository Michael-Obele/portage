//! `portage-scan` — the filesystem half of Portage's scans, in Rust.
//! The engine owns every DECISION; this binary only walks and hashes, the two
//! things JavaScript cannot do on a FUSE mount.

mod digest;
mod walk;

use std::io::Read;
use std::process::ExitCode;
use std::time::Instant;

use serde::{Deserialize, Serialize};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Backstop only: a deeper tree is a corrupt structure or an unseen symlink loop.
///
/// The real archive has a legitimate 462-segment chain, so a low cap hides files.
const DEPTH_BACKSTOP: usize = 4096;

/// Must exceed any real tree; asserts the intent at COMPILE time.
const _: () = assert!(DEPTH_BACKSTOP > 1024);

/// How many read failures are carried in a response; a fully refused tree would
/// otherwise dwarf the answer that was asked for.
pub const MAX_ERRORS: usize = 50;

#[derive(Debug, Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
enum Request {
    /// Enumerate every regular file under each root.
    Walk(walk::WalkRequest),
    /// Hash a known list of files relative to one root.
    Digest(digest::DigestRequest),
}

#[derive(Debug, Serialize)]
struct Response<T> {
    ok: bool,
    version: &'static str,
    #[serde(flatten)]
    body: T,
}

#[derive(Debug, Serialize)]
struct Rejection {
    error: String,
}

/// Die when the engine does: an orphaned walker keeps reading the drive after a
/// restart. Linux-only; elsewhere the orphan is the residual risk.
#[cfg(target_os = "linux")]
fn die_with_parent() {
    // SAFETY: `prctl` with a constant option and a signal number has no memory
    // contracts. If it fails we simply keep today's behaviour.
    unsafe {
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
    }
    // The parent may already be gone between spawn and this call, in which case
    // the signal will never fire.
    if unsafe { libc::getppid() } == 1 {
        std::process::exit(0);
    }
}

#[cfg(not(target_os = "linux"))]
fn die_with_parent() {}

fn main() -> ExitCode {
    die_with_parent();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--version" || arg == "-V") {
        println!("portage-scan {VERSION}");
        return ExitCode::SUCCESS;
    }

    let mut raw = String::new();
    if let Err(err) = std::io::stdin().read_to_string(&mut raw) {
        return reject(&format!("could not read the request from stdin: {err}"));
    }
    let raw = raw.trim();
    if raw.is_empty() {
        return reject("the request was empty; send one JSON object on stdin");
    }

    let started = Instant::now();
    let request: Request = match serde_json::from_str(raw) {
        Ok(request) => request,
        Err(err) => return reject(&format!("the request is not valid: {err}")),
    };

    match request {
        Request::Walk(request) => match walk::run(request, started) {
            Ok(body) => emit(&Response {
                ok: true,
                version: VERSION,
                body,
            }),
            Err(err) => reject(&err),
        },
        Request::Digest(request) => match digest::run(request, started) {
            Ok(body) => emit(&Response {
                ok: true,
                version: VERSION,
                body,
            }),
            Err(err) => reject(&err),
        },
    }
}

fn emit<T: Serialize>(response: &Response<T>) -> ExitCode {
    match serde_json::to_string(response) {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("portage-scan: could not encode the response: {err}");
            ExitCode::FAILURE
        }
    }
}

fn reject(message: &str) -> ExitCode {
    let body = Rejection {
        error: message.to_string(),
    };
    match serde_json::to_string(&Response {
        ok: false,
        version: VERSION,
        body,
    }) {
        Ok(json) => {
            println!("{json}");
            ExitCode::from(2)
        }
        Err(_) => {
            eprintln!("portage-scan: {message}");
            ExitCode::from(2)
        }
    }
}

/// A process-wide lock for tests that change the working directory: the walker
/// and digester `chdir` on purpose, and a process has exactly one cwd, so any
/// test calling `run` holds this for its whole body.
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::{Mutex, MutexGuard, OnceLock};

    pub fn cwd_lock() -> MutexGuard<'static, ()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_walk_request_round_trips_from_the_documented_shape() {
        let json = r#"{"command":"walk","roots":["/tmp"],"minSize":1,
            "maxDepth":null,"skipHidden":true,"excludeDirs":[".portage"]}"#;
        let request: Request = serde_json::from_str(json).expect("parses");
        match request {
            Request::Walk(walk) => {
                assert_eq!(walk.roots, vec!["/tmp".to_string()]);
                assert_eq!(walk.min_size, 1);
                assert_eq!(walk.max_depth, None);
                assert!(walk.skip_hidden);
                assert_eq!(walk.exclude_dirs, vec![".portage".to_string()]);
            }
            Request::Digest(_) => panic!("parsed as the wrong command"),
        }
    }

    #[test]
    fn a_digest_request_round_trips_from_the_documented_shape() {
        let json = r#"{"command":"digest","root":"/tmp","mode":"full",
            "relatives":["a"],"threads":4}"#;
        let request: Request = serde_json::from_str(json).expect("parses");
        match request {
            Request::Digest(digest) => {
                assert_eq!(digest.root, "/tmp");
                assert_eq!(digest.mode, digest::DigestMode::Full);
                assert_eq!(digest.relatives, vec!["a".to_string()]);
                assert_eq!(digest.threads, Some(4));
            }
            Request::Walk(_) => panic!("parsed as the wrong command"),
        }
    }

    #[test]
    fn an_unknown_command_is_a_rejection_not_a_panic() {
        let request: Result<Request, _> = serde_json::from_str(r#"{"command":"nope"}"#);
        assert!(request.is_err());
    }
}
