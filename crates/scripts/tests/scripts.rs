use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use notepad_scripts::{
    create, list, parse_header, run_command, FailureKind, Header, Language, Tab, Template,
};
use tempfile::TempDir;

static RUN: AtomicBool = AtomicBool::new(false);
const TIMEOUT: Duration = Duration::from_secs(30);

#[test]
fn headers_are_read_from_any_comments() {
    let header = parse_header(
        "#!/bin/sh\n# @name Sort numbers\n#   @shortcut Ctrl+Shift+1\n\n# @command python \"{script}\" --fast\n# @other x\nexit\n# @name Later",
    );
    assert_eq!(
        header,
        Header {
            name: Some("Sort numbers".into()),
            shortcut: Some("Ctrl+Shift+1".into()),
            command: Some(vec!["python".into(), "{script}".into(), "--fast".into()]),
        }
    );
    let typescript = parse_header("/**\n * @name Quote\n */\n// @shortcut\nexport default 1;");
    assert_eq!(typescript.name.as_deref(), Some("Quote"));
    assert_eq!(typescript.shortcut, None);
    assert_eq!(
        parse_header("REM @name Batch\r\n@echo off").name.as_deref(),
        Some("Batch")
    );
    assert_eq!(parse_header("-- @name Lua").name.as_deref(), Some("Lua"));
    assert_eq!(parse_header("code\n// @name Late"), Header::default());
}

#[test]
fn scripts_are_found_with_their_names() {
    let folder = TempDir::new().unwrap();
    let path = |name: &str| folder.path().join(name);
    fs::write(path("b.cs"), "Console.Write(1);").unwrap();
    fs::write(path("a.ts"), "").unwrap();
    fs::write(path("c.py"), "").unwrap();
    fs::write(path("d.exe"), "").unwrap();
    fs::write(path("old.csx"), "public class ManipulateText {}").unwrap();
    fs::write(path("old.json"), r#"{ "name": "Old" }"#).unwrap();
    fs::write(
        path("e.txt"),
        "\u{feff}# @name Uppercase\n# @command tr a-z A-Z\n# @shortcut Ctrl+Shift+1\n",
    )
    .unwrap();
    fs::create_dir(path("folder.ts")).unwrap();

    let scripts = list(folder.path(), true).unwrap();
    let names: Vec<_> = scripts.iter().map(|script| script.name.as_str()).collect();
    assert_eq!(names, ["a", "b", "c", "Uppercase"]);
    assert_eq!(scripts[0].language, Language::Typescript);
    assert_eq!(scripts[1].language, Language::Command);
    assert_eq!(scripts[1].command.as_ref().unwrap()[..2], ["dotnet", "run"]);
    assert_eq!(
        scripts[2].command.as_ref().unwrap().last().unwrap(),
        "{script}"
    );
    assert_eq!(scripts[3].shortcut.as_deref(), Some("Ctrl+Shift+1"));
    assert_eq!(scripts[3].command.as_ref().unwrap(), &["tr", "a-z", "A-Z"]);
    assert!(list(&folder.path().join("missing"), true)
        .unwrap()
        .is_empty());

    // Mobile systems can't run programs.
    let names: Vec<_> = list(folder.path(), false)
        .unwrap()
        .into_iter()
        .map(|script| script.name)
        .collect();
    assert_eq!(names, ["a"]);
}

#[test]
fn new_scripts_get_free_names() {
    let folder = TempDir::new().unwrap();
    let first = create(folder.path(), Template::Typescript, "Sort").unwrap();
    let second = create(folder.path(), Template::Typescript, "Sort").unwrap();
    let odd = create(folder.path(), Template::Csharp, "a/b?").unwrap();
    let command = create(folder.path(), Template::Command, "Upper").unwrap();
    assert_eq!(first.file_name().unwrap(), "Sort.ts");
    assert_eq!(second.file_name().unwrap(), "Sort (2).ts");
    assert_eq!(odd.file_name().unwrap(), "a_b_.cs");
    assert!(fs::read_to_string(&first)
        .unwrap()
        .contains("export default function run"));
    let names: Vec<_> = list(folder.path(), true)
        .unwrap()
        .into_iter()
        .map(|script| script.name)
        .collect();
    assert_eq!(names, ["a/b?", "Sort", "Sort", "Upper"]);
    assert!(list(folder.path(), true)
        .unwrap()
        .iter()
        .all(|script| script.shortcut.is_none()));
    assert!(command.exists());
}

/// A command script that copies the standard input to the standard output.
fn echo(folder: &Path) -> (Vec<String>, PathBuf) {
    if cfg!(windows) {
        let script = folder.join("echo.ps1");
        let code = "[Console]::InputEncoding = [Text.Encoding]::UTF8\n\
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n\
            $text = [Console]::In.ReadToEnd()\n\
            if ($text -eq 'fail') { [Console]::Error.Write('it failed'); exit 3 }\n\
            if ($text -eq 'wait') { Start-Sleep 20 }\n\
            [Console]::Out.Write($text.ToUpperInvariant() + $env:SCRIPTNOTEPAD_FILE + $env:SCRIPTNOTEPAD_EOL)\n";
        fs::write(&script, code).unwrap();
        let command = [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            "{script}",
        ];
        (command.map(String::from).to_vec(), script)
    } else {
        let script = folder.join("echo.sh");
        let code = "text=$(cat)\n\
            if [ \"$text\" = fail ]; then echo 'it failed' >&2; exit 3; fi\n\
            if [ \"$text\" = wait ]; then sleep 20; fi\n\
            printf '%s%s%s' \"$(printf '%s' \"$text\" | tr '[:lower:]' '[:upper:]')\" \"$SCRIPTNOTEPAD_FILE\" \"$SCRIPTNOTEPAD_EOL\"\n";
        fs::write(&script, code).unwrap();
        (["sh", "{script}"].map(String::from).to_vec(), script)
    }
}

#[test]
fn command_scripts_get_the_text_and_can_be_stopped() {
    let folder = TempDir::new().unwrap();
    let (command, script) = echo(folder.path());
    let tab = Tab {
        file: Some("/x.txt"),
        eol: "crlf",
        language: "plaintext",
    };
    let run = |text: &str, timeout, cancel: &AtomicBool| {
        run_command(&command, &script, &tab, text, timeout, cancel)
    };
    assert_eq!(run("äö €", TIMEOUT, &RUN).unwrap(), "ÄÖ €/x.txtcrlf");
    let big = "line\n".repeat(200_000);
    assert_eq!(
        run(&big, TIMEOUT, &RUN).unwrap().len(),
        big.len() + "/x.txtcrlf".len()
    );

    let failure = run("fail", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Runtime);
    assert!(
        failure.message.contains("exit code 3: it failed"),
        "{failure}"
    );

    let started = Instant::now();
    let failure = run("wait", Duration::from_secs(2), &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Timeout);
    assert!(started.elapsed() < Duration::from_secs(10));

    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    assert_eq!(
        run("wait", TIMEOUT, &cancel).unwrap_err().kind,
        FailureKind::Cancelled
    );

    let missing = ["no-such-program-here".to_string()];
    let failure = run_command(&missing, &script, &Tab::default(), "", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Start);
}

#[test]
fn csharp_scripts_run_with_dotnet() {
    if std::process::Command::new("dotnet")
        .arg("--list-sdks")
        .output()
        .map_or(true, |output| {
            !String::from_utf8_lossy(&output.stdout).lines().any(|line| {
                line.split('.')
                    .next()
                    .and_then(|major| major.parse::<u32>().ok())
                    >= Some(10)
            })
        })
    {
        eprintln!("SKIPPED: the .NET 10 SDK isn't installed");
        return;
    }
    let folder = TempDir::new().unwrap();
    let script = create(folder.path(), Template::Csharp, "Lines").unwrap();
    let command = ["dotnet", "run", "{script}"].map(String::from);
    let run = |script: &Path, text: &str| {
        run_command(
            &command,
            script,
            &Tab::default(),
            text,
            Duration::from_secs(300),
            &RUN,
        )
    };
    assert_eq!(run(&script, "a\näö €\n").unwrap(), "a\näö €\n");

    let broken = folder.path().join("Broken.cs");
    fs::write(&broken, "// @name Broken\nvar x = ;\n").unwrap();
    let failure = run(&broken, "").unwrap_err();
    assert_eq!(failure.kind, FailureKind::Compile, "{failure}");
    assert_eq!((failure.errors[0].line, failure.errors[0].column), (2, 9));
}
