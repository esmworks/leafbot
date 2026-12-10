//! The bots' computers on a server whose container has no Docker. Run as `openrustbot-computer serve` it is the computer
//! service, in a container of its own; run as `orb-docker` (a link to it) it is the docker program the server is given.

mod args;
mod client;
mod exit;
mod sandbox;
mod service;
mod wire;

use std::path::PathBuf;

fn main() {
    // SAFETY: first thing, before the runtime starts a thread.
    unsafe { adopt_earlier_names() };
    let mut all = std::env::args();
    let called = all.next().unwrap_or_default();
    let rest: Vec<String> = all.collect();
    let runtime = match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
        Ok(runtime) => runtime,
        Err(e) => {
            eprintln!("orb-computer: the runtime could not start: {e}");
            std::process::exit(1);
        }
    };
    let as_docker = std::path::Path::new(&called).file_name().is_some_and(|n| n == "orb-docker");
    let code = if as_docker {
        runtime.block_on(client::run(rest))
    } else if rest.first().map(String::as_str) == Some("serve") {
        let socket = std::env::var_os(wire::SOCKET_ENV).map(PathBuf::from).unwrap_or_else(|| PathBuf::from(wire::DEFAULT_SOCKET));
        let data = std::env::var_os("ORB_COMPUTER_DATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/data"));
        let max = std::env::var("ORB_COMPUTER_MAX").ok().and_then(|m| m.parse().ok()).filter(|m| *m > 0).unwrap_or(service::DEFAULT_MAX);
        match runtime.block_on(service::serve(&socket, data, max)) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("orb-computer: {e:#}");
                1
            }
        }
    } else if let Some(("docker", docker_args)) = rest.split_first().map(|(first, others)| (first.as_str(), others)) {
        runtime.block_on(client::run(docker_args.to_vec()))
    } else {
        eprintln!("usage: openrustbot-computer serve | openrustbot-computer docker <docker arguments> | orb-docker <docker arguments>");
        2
    };
    std::process::exit(code);
}

/// Sets `LEAFBOT_X` from `OPENRUSTBOT_X` wherever only the earlier name is given: the settings had those names before
/// the product was named Leaf Bot, and a compose file written then still gives them. The server does the same
/// (`protocol::env`); this program keeps its few dependencies and has its own copy.
///
/// # Safety
///
/// Changes the process's environment: only before any other thread exists.
unsafe fn adopt_earlier_names() {
    let vars: Vec<_> = std::env::vars_os().collect();
    for (name, value) in &vars {
        let Some(rest) = name.to_str().and_then(|n| n.strip_prefix("OPENRUSTBOT_")) else { continue };
        let new = format!("LEAFBOT_{rest}");
        if std::env::var_os(&new).is_none() {
            // SAFETY: the caller runs this before any other thread exists.
            unsafe { std::env::set_var(new, value) };
        }
    }
}
