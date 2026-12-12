//! The docker commands the OpenRustBot server gives for its bots' computers, read from their arguments. Only what the server
//! sends is understood; anything else is refused by name, so a change on the server's side shows at once.

/// The image every sandbox runs: the desktop this service is built with. The server names it by a tag that is a hash of
/// its files; any tag of this name is taken to be it.
pub const IMAGE_NAME: &str = "openrustbot-computer";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Version,
    /// `image inspect --format F IMAGE`
    ImageInspect { format: String, image: String },
    Build,
    /// `inspect [--type container] --format F NAME`
    Inspect { format: String, name: String },
    Run(RunArgs),
    Start { name: String },
    Stop { name: String, seconds: u64 },
    Remove { name: String },
    VolumeRemove { volume: String },
    Exec(ExecArgs),
}

#[derive(Debug, PartialEq, Eq, Default)]
pub struct RunArgs {
    pub name: String,
    pub volume: String,
    pub env: Vec<(String, String)>,
    pub image: String,
    /// What the container runs instead of the image's own command (`sleep infinity` for an image without a desktop).
    pub command: Vec<String>,
}

#[derive(Debug, PartialEq, Eq, Default)]
pub struct ExecArgs {
    pub name: String,
    pub input: bool,
    pub dir: Option<String>,
    pub env: Vec<(String, String)>,
    pub command: Vec<String>,
}

/// A container's or a volume's name: what docker itself takes, and nothing a path could be built from.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

pub fn ours(image: &str) -> bool {
    image.split_once(':').map_or(image, |(name, _)| name) == IMAGE_NAME
}

fn env_pair(given: &str) -> Result<(String, String), String> {
    let (k, v) = given.split_once('=').ok_or_else(|| format!("{given:?} is not NAME=VALUE"))?;
    if k.is_empty() || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(format!("{k:?} is not a variable's name"));
    }
    Ok((k.to_owned(), v.to_owned()))
}

fn name_of(given: Option<&String>, what: &str) -> Result<String, String> {
    let name = given.ok_or_else(|| format!("{what} is missing"))?;
    if !valid_name(name) {
        return Err(format!("{name:?} is not a {what}"));
    }
    Ok(name.clone())
}

pub fn parse(args: &[String]) -> Result<Command, String> {
    let word = |i: usize| args.get(i).map(String::as_str);
    match word(0) {
        Some("version") => Ok(Command::Version),
        Some("build") => Ok(Command::Build),
        Some("image") if word(1) == Some("inspect") => {
            let (format, rest) = format_and_rest(args.get(2..).unwrap_or_default())?;
            Ok(Command::ImageInspect { format, image: rest.first().cloned().ok_or("the image is missing")? })
        }
        Some("inspect") => {
            let (format, rest) = format_and_rest(args.get(1..).unwrap_or_default())?;
            Ok(Command::Inspect { format, name: name_of(rest.first(), "container name")? })
        }
        Some("start") => Ok(Command::Start { name: name_of(args.get(1), "container name")? }),
        Some("stop") => {
            let mut seconds = 10;
            let mut i = 1;
            if matches!(word(1), Some("--time" | "-t")) {
                seconds = word(2).and_then(|s| s.parse().ok()).ok_or("--time needs a number")?;
                i = 3;
            }
            Ok(Command::Stop { name: name_of(args.get(i), "container name")?, seconds })
        }
        Some("rm") => {
            let i = if matches!(word(1), Some("-f" | "--force")) { 2 } else { 1 };
            Ok(Command::Remove { name: name_of(args.get(i), "container name")? })
        }
        Some("volume") if word(1) == Some("rm") => {
            let i = if matches!(word(2), Some("-f" | "--force")) { 3 } else { 2 };
            Ok(Command::VolumeRemove { volume: name_of(args.get(i), "volume name")? })
        }
        Some("run") => parse_run(args.get(1..).unwrap_or_default()).map(Command::Run),
        Some("exec") => parse_exec(args.get(1..).unwrap_or_default()).map(Command::Exec),
        _ => Err(format!("the computer service does not do `{}`", args.join(" "))),
    }
}

/// `--type container` is passed over; `--format F` is taken; what follows is the rest.
fn format_and_rest(args: &[String]) -> Result<(String, &[String]), String> {
    let mut format = None;
    let mut i = 0;
    while let Some(a) = args.get(i) {
        match a.as_str() {
            "--type" => i += 2,
            "--format" | "-f" => {
                format = Some(args.get(i + 1).ok_or("--format needs a value")?.clone());
                i += 2;
            }
            _ => break,
        }
    }
    Ok((format.ok_or("--format is missing")?, args.get(i..).ok_or("--type needs a value")?))
}

fn parse_run(args: &[String]) -> Result<RunArgs, String> {
    let mut run = RunArgs::default();
    let mut i = 0;
    while let Some(a) = args.get(i) {
        let value = || args.get(i + 1).cloned().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "-d" | "--init" | "--rm" => i += 1,
            "--name" => {
                run.name = name_of(args.get(i + 1), "container name")?;
                i += 2;
            }
            "-v" | "--volume" => {
                let v = value()?;
                let (volume, target) = v.split_once(':').ok_or(format!("{v:?} is not VOLUME:PATH"))?;
                if target != "/root" {
                    return Err(format!("a computer's volume goes at /root, not {target}"));
                }
                run.volume = name_of(Some(&volume.to_owned()), "volume name")?;
                i += 2;
            }
            "-e" | "--env" => {
                run.env.push(env_pair(&value()?)?);
                i += 2;
            }
            // Limits and the like are the service's own: its container's.
            "--label" | "--network" | "--hostname" | "--memory" | "--cpus" | "--pids-limit" | "--shm-size" => {
                value()?;
                i += 2;
            }
            other if other.starts_with('-') => return Err(format!("run {other} is not understood here")),
            _ => break,
        }
    }
    if run.name.is_empty() {
        return Err("--name is missing".into());
    }
    if run.volume.is_empty() {
        return Err("the volume is missing".into());
    }
    run.image = args.get(i).cloned().ok_or("the image is missing")?;
    run.command = args.get(i + 1..).unwrap_or_default().to_vec();
    Ok(run)
}

fn parse_exec(args: &[String]) -> Result<ExecArgs, String> {
    let mut exec = ExecArgs::default();
    let mut i = 0;
    while let Some(a) = args.get(i) {
        match a.as_str() {
            "-i" => {
                exec.input = true;
                i += 1;
            }
            "-w" | "--workdir" => {
                exec.dir = Some(args.get(i + 1).cloned().ok_or("-w needs a folder")?);
                i += 2;
            }
            "-e" | "--env" => {
                exec.env.push(env_pair(args.get(i + 1).ok_or("-e needs a value")?)?);
                i += 2;
            }
            other if other.starts_with('-') => return Err(format!("exec {other} is not understood here")),
            _ => break,
        }
    }
    exec.name = name_of(args.get(i), "container name")?;
    exec.command = args.get(i + 1..).unwrap_or_default().to_vec();
    if exec.command.is_empty() {
        return Err("the command is missing".into());
    }
    Ok(exec)
}

/// `inspect`'s answer: the server asks for whether the container runs and the image it was made from.
pub fn fill_container(format: &str, running: bool, image: &str) -> String {
    format.replace("{{.State.Running}}", if running { "true" } else { "false" }).replace("{{.Config.Image}}", image)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(line: &[&str]) -> Result<Command, String> {
        parse(&line.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>())
    }

    #[test]
    fn the_servers_commands_are_read() {
        assert_eq!(p(&["version", "--format", "{{.Server.Version}}"]), Ok(Command::Version));
        assert_eq!(
            p(&["image", "inspect", "--format", "{{.Id}}", "openrustbot-computer:abc"]),
            Ok(Command::ImageInspect { format: "{{.Id}}".into(), image: "openrustbot-computer:abc".into() })
        );
        assert_eq!(
            p(&["inspect", "--type", "container", "--format", "{{.State.Running}} {{.Config.Image}}", "openrustbot-b1"]),
            Ok(Command::Inspect { format: "{{.State.Running}} {{.Config.Image}}".into(), name: "openrustbot-b1".into() })
        );
        assert_eq!(p(&["stop", "--time", "3", "openrustbot-b1"]), Ok(Command::Stop { name: "openrustbot-b1".into(), seconds: 3 }));
        assert_eq!(p(&["rm", "--force", "openrustbot-b1"]), Ok(Command::Remove { name: "openrustbot-b1".into() }));
        assert_eq!(p(&["rm", "-f", "openrustbot-b1"]), Ok(Command::Remove { name: "openrustbot-b1".into() }));
        assert_eq!(p(&["volume", "rm", "--force", "openrustbot-b1-home"]), Ok(Command::VolumeRemove { volume: "openrustbot-b1-home".into() }));
        assert_eq!(p(&["start", "openrustbot-b1"]), Ok(Command::Start { name: "openrustbot-b1".into() }));
    }

    #[test]
    fn a_type_with_nothing_after_it_is_refused() {
        assert_eq!(p(&["inspect", "--format", "{{.Id}}", "--type"]), Err("--type needs a value".into()));
    }

    #[test]
    fn a_run_keeps_its_name_volume_language_and_image() {
        let run = p(&[
            "run", "-d", "--name", "openrustbot-b1", "--label", "openrustbot.bot=b1", "--init", "--network", "bridge", "-v",
            "openrustbot-b1-home:/root", "--hostname", "computer", "--memory", "4g", "--cpus", "2", "--pids-limit", "4096",
            "--shm-size", "1g", "-e", "LANG=tr_TR.UTF-8", "-e", "TZ=Europe/Istanbul", "openrustbot-computer:abc",
        ]);
        assert_eq!(
            run,
            Ok(Command::Run(RunArgs {
                name: "openrustbot-b1".into(),
                volume: "openrustbot-b1-home".into(),
                env: vec![("LANG".into(), "tr_TR.UTF-8".into()), ("TZ".into(), "Europe/Istanbul".into())],
                image: "openrustbot-computer:abc".into(),
                command: vec![],
            }))
        );
        let Ok(Command::Run(other)) = p(&["run", "-d", "--name", "n", "-v", "v:/root", "alpine:3.20", "sleep", "infinity"]) else { panic!() };
        assert_eq!((other.image.as_str(), other.command.len()), ("alpine:3.20", 2));
        assert!(p(&["run", "--name", "n", "-v", "v:/etc", "x"]).is_err(), "only /root");
        assert!(p(&["run", "--privileged", "--name", "n", "-v", "v:/root", "x"]).is_err());
    }

    #[test]
    fn an_exec_keeps_its_input_folder_variables_and_command() {
        let Ok(Command::Exec(e)) = p(&["exec", "-i", "-w", "/root", "-e", "ORB_RUN=7", "openrustbot-b1", "sh", "-c", "cat > \"$1\"", "sh", "a b"]) else {
            panic!()
        };
        assert!(e.input);
        assert_eq!(e.dir.as_deref(), Some("/root"));
        assert_eq!(e.env, vec![("ORB_RUN".into(), "7".into())]);
        assert_eq!(e.name, "openrustbot-b1");
        assert_eq!(e.command, ["sh", "-c", "cat > \"$1\"", "sh", "a b"]);
        assert!(p(&["exec", "openrustbot-b1"]).is_err());
        assert!(p(&["exec", "--privileged", "x", "sh"]).is_err());
    }

    #[test]
    fn names_cannot_reach_out_of_their_folder() {
        for bad in ["", "../x", "a/b", ".hidden", "-f", "a b"] {
            assert!(!valid_name(bad), "{bad:?}");
        }
        assert!(valid_name("openrustbot-01HZX9-home"));
        assert!(ours("openrustbot-computer:0123abcd") && ours("openrustbot-computer") && !ours("alpine:3.20"));
        assert_eq!(fill_container("{{.State.Running}} {{.Config.Image}}", true, "openrustbot-computer:a"), "true openrustbot-computer:a");
    }
}
