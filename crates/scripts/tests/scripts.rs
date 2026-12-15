use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use notepad_scripts::csharp::find_host;
use notepad_scripts::{
    create, list, run_command, CsharpHost, FailureKind, Input, Language, Script, Template,
};
use tempfile::TempDir;

static RUN: AtomicBool = AtomicBool::new(false);
const TIMEOUT: Duration = Duration::from_secs(30);

fn fixture(name: &str) -> String {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name),
    )
    .unwrap()
}

#[test]
fn scripts_are_found_with_their_names() {
    let folder = TempDir::new().unwrap();
    let path = |name: &str| folder.path().join(name);
    fs::write(path("b.csx"), "").unwrap();
    fs::write(path("a.ts"), "").unwrap();
    fs::write(path("c.py"), "").unwrap();
    fs::write(path("d.exe"), "").unwrap();
    fs::write(path("e.txt"), "").unwrap();
    fs::write(
        path("e.json"),
        r#"{ "name": "Uppercase", "command": ["tr", "a-z", "A-Z"], "shortcut": "Ctrl+Shift+1" }"#,
    )
    .unwrap();
    fs::write(path("b.json"), "{ broken").unwrap();
    fs::create_dir(path("folder.csx")).unwrap();

    let scripts = list(folder.path()).unwrap();
    let names: Vec<_> = scripts.iter().map(|script| script.name.as_str()).collect();
    assert_eq!(names, ["a", "b", "c", "Uppercase"]);
    assert_eq!(scripts[0].language, Language::Typescript);
    assert_eq!(scripts[1].language, Language::Csharp);
    assert_eq!(
        scripts[2].command.as_ref().unwrap().last().unwrap(),
        "{script}"
    );
    assert_eq!(scripts[3].shortcut.as_deref(), Some("Ctrl+Shift+1"));
    assert_eq!(scripts[3].command.as_ref().unwrap()[0], "tr");
    assert!(list(&folder.path().join("missing")).unwrap().is_empty());

    // The importer writes what the old program stored about a script.
    fs::write(
        path("b.json"),
        r#"{ "name": "Imported", "language": "csharp", "input": "lines" }"#,
    )
    .unwrap();
    let imported = list(folder.path())
        .unwrap()
        .into_iter()
        .find(|script| script.name == "Imported")
        .unwrap();
    assert_eq!(imported.input, Some(Input::Lines));
    assert!(imported.gets_lines("public class ManipulateText {}"));
    let inferred = Script {
        input: None,
        ..imported
    };
    assert!(inferred.gets_lines("public class ManipulateLineLines {}"));
    assert!(!inferred.gets_lines("public class ManipulateText {}"));
}

#[test]
fn new_scripts_get_free_names() {
    let folder = TempDir::new().unwrap();
    let first = create(folder.path(), Template::CsharpLines, "Sort").unwrap();
    let second = create(folder.path(), Template::CsharpText, "Sort").unwrap();
    let odd = create(folder.path(), Template::Typescript, "a/b?").unwrap();
    assert_eq!(first.file_name().unwrap(), "Sort.csx");
    assert_eq!(second.file_name().unwrap(), "Sort (2).csx");
    assert_eq!(odd.file_name().unwrap(), "a_b_.ts");
    assert!(fs::read_to_string(&first)
        .unwrap()
        .contains("class ManipulateLineLines"));
    let names: Vec<_> = list(folder.path())
        .unwrap()
        .into_iter()
        .map(|script| script.name)
        .collect();
    assert_eq!(names, ["a/b?", "Sort", "Sort"]);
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
            [Console]::Out.Write($text.ToUpperInvariant() + $env:SCRIPTNOTEPAD_FILE)\n";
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
            printf '%s%s' \"$(printf '%s' \"$text\" | tr '[:lower:]' '[:upper:]')\" \"$SCRIPTNOTEPAD_FILE\"\n";
        fs::write(&script, code).unwrap();
        (["sh", "{script}"].map(String::from).to_vec(), script)
    }
}

#[test]
fn command_scripts_get_the_text_and_can_be_stopped() {
    let folder = TempDir::new().unwrap();
    let (command, script) = echo(folder.path());
    let run = |text: &str, timeout, cancel: &AtomicBool| {
        run_command(&command, &script, Some("/x.txt"), text, timeout, cancel)
    };
    assert_eq!(run("äö €", TIMEOUT, &RUN).unwrap(), "ÄÖ €/x.txt");
    let big = "line\n".repeat(200_000);
    assert_eq!(
        run(&big, TIMEOUT, &RUN).unwrap().len(),
        big.len() + "/x.txt".len()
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
    let failure = run_command(&missing, &script, None, "", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Start);
}

/// The host built by `npm run build-csharp-host`, if it has been built.
fn host() -> Option<CsharpHost> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/csharp-host");
    match find_host(&folder) {
        Some(executable) => Some(CsharpHost::new(Some(executable), Duration::from_secs(2))),
        None => {
            eprintln!("SKIPPED: the C# host hasn't been built");
            None
        }
    }
}

#[test]
fn the_old_default_scripts_run_unchanged() {
    let Some(host) = host() else { return };
    let run = |code: &str, lines, text| host.run(code, lines, text, TIMEOUT, &RUN);

    let replace = fixture("simple-replace.csx");
    assert_eq!(
        run(&replace, true, "value1 a\r\nb value1\nlast value1").unwrap(),
        "value2 a\r\nb value2\nlast value2"
    );
    assert_eq!(run(&replace, true, "").unwrap(), "");
    assert_eq!(run(&replace, true, "value1\n").unwrap(), "value2\n");

    let line_endings = fixture("simple-line-ending-change.csx");
    assert_eq!(
        run(&line_endings, false, "a\r\nb\r\nä😀").unwrap(),
        "a\nb\nä😀"
    );

    let xml = fixture("simple-xml-manipulation.csx");
    let pretty = run(&xml, false, "<a><b x=\"1\"/></a>").unwrap();
    assert_eq!(pretty.replace("\r\n", "\n"), "<a>\n  <b x=\"1\" />\n</a>");
    let failure = run(&xml, false, "not xml").unwrap_err();
    assert_eq!(
        (failure.kind, failure.line),
        (FailureKind::Runtime, Some(17))
    );
}

#[test]
fn errors_in_csharp_scripts_are_reported() {
    let Some(host) = host() else { return };
    let run =
        |code: &str, timeout, cancel: &AtomicBool| host.run(code, false, "text", timeout, cancel);

    let failure = run("public class ManipulateText\n{\n    public static string Evaluate(string t) => t.Foo();\n}", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Compile);
    assert_eq!((failure.errors[0].line, failure.errors[0].column), (3, 50));

    let failure = run("public class Other {}", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::Entry);
    assert!(failure.message.contains("ManipulateText"), "{failure}");

    let console = "public class ManipulateText { public static string Evaluate(string t) { System.Console.WriteLine(\"x\"); return t + \"!\"; } }";
    assert_eq!(run(console, TIMEOUT, &RUN).unwrap(), "text!");

    // A script that never ends is stopped, and the next one starts a new host.
    let forever = "public class ManipulateText { public static string Evaluate(string t) { while (true) {} } }";
    let started = Instant::now();
    assert_eq!(
        run(forever, Duration::from_secs(2), &RUN).unwrap_err().kind,
        FailureKind::Timeout
    );
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(!host.is_running());
    assert_eq!(run(console, TIMEOUT, &RUN).unwrap(), "text!");

    // The host stops when it hasn't been used for a while.
    assert!(host.is_running());
    let deadline = Instant::now() + Duration::from_secs(10);
    while host.is_running() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(100));
    }
    assert!(!host.is_running());

    let missing = CsharpHost::new(None, Duration::from_secs(60));
    let failure = missing.run(console, false, "", TIMEOUT, &RUN).unwrap_err();
    assert_eq!(failure.kind, FailureKind::NoRuntime);
}
