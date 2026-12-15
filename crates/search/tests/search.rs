use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use notepad_search::folder::walk;
use notepad_search::text::{offsets, positions, preview, replace};
use notepad_search::{normalize, Error, Folder, Found, Mode, Position, Query, Searcher};
use tempfile::TempDir;

static RUN: AtomicBool = AtomicBool::new(false);

fn query(text: &str, mode: Mode) -> Query {
    Query {
        text: text.into(),
        mode,
        match_case: true,
        whole_word: false,
    }
}

fn run(query: &Query, text: &str, replacement: Option<&str>) -> Vec<Found> {
    let searcher = Searcher::new(query).unwrap();
    let replacement = replacement.map(|text| searcher.replacement(text));
    searcher
        .find(&normalize(text), replacement.as_ref(), usize::MAX, &RUN)
        .unwrap()
        .0
}

/// The texts of the matches.
fn find(query: &Query, text: &str) -> Vec<String> {
    let normalized = normalize(text);
    run(query, text, None)
        .into_iter()
        .map(|found| normalized[found.range].into())
        .collect()
}

fn replaced(text: &str, mode: Mode, pattern: &str, replacement: &str) -> String {
    let query = query(pattern, mode);
    replace(text, &run(&query, text, Some(replacement)), "\r\n")
}

#[test]
fn special_characters_mean_something_only_in_their_mode() {
    let text = "a.b a*b axb a12b\ta\\tb";
    assert_eq!(find(&query("a.b", Mode::Normal), text), ["a.b"]);
    assert_eq!(find(&query("a*b", Mode::Normal), text), ["a*b"]);
    assert_eq!(find(&query(r"a\tb", Mode::Normal), text), [r"a\tb"]);
    assert_eq!(find(&query(r"b\ta", Mode::Extended), text), ["b\ta"]);
    assert_eq!(
        find(&query("a.b", Mode::Regex), text),
        ["a.b", "a*b", "axb"]
    );
    assert_eq!(
        find(&query("a?b", Mode::Wildcard), text),
        ["a.b", "a*b", "axb"]
    );
    assert_eq!(find(&query("a%%b", Mode::Wildcard), text), ["a12b"]);
    assert_eq!(find(&query("a#b", Mode::Wildcard), text), ["a12b"]);
    // Characters that would mean something in a regular expression.
    assert_eq!(
        find(&query("f(*)", Mode::Wildcard), "f() f(1)\nf(2)"),
        ["f() f(1)", "f(2)"]
    );
}

#[test]
fn extended_mode_interprets_escapes() {
    let found = |pattern, text| find(&query(pattern, Mode::Extended), text).len();
    assert_eq!(found(r"\xE4\u20AC\\", "ä€\\"), 1);
    assert_eq!(found(r"a\r\nb", "a\r\nb a\nb a\rb"), 3);
    assert_eq!(found(r"\q\x+1\u12", r"\q\x+1\u12"), 1);
    assert_eq!(found(r"\", r"a\"), 1);
}

#[test]
fn line_endings_do_not_change_the_result() {
    for text in ["a\nb\n\nc", "a\r\nb\r\n\r\nc", "a\rb\r\rc"] {
        assert_eq!(find(&query("^.$", Mode::Regex), text), ["a", "b", "c"]);
        for pattern in [r"b\r\n", r"b\r?\n", r"b\n", "b(\r\n|\n)"] {
            assert_eq!(
                find(&query(pattern, Mode::Regex), text),
                ["b\n"],
                "{pattern}"
            );
        }
        assert_eq!(find(&query(r"[^\r\n]+", Mode::Regex), text).len(), 3);
    }
    // An escaped backslash before an r isn't a line ending.
    assert_eq!(find(&query(r"\\r\n", Mode::Regex), "\\r\nx"), ["\\r\n"]);
}

#[test]
fn case_and_whole_words() {
    let mut query = query("äiti", Mode::Normal);
    let text = "ÄITI äiti äitien (äiti) _äiti äiti";
    assert_eq!(find(&query, text).len(), 5);
    query.whole_word = true;
    assert_eq!(find(&query, text).len(), 3);
    query.match_case = false;
    assert_eq!(find(&query, text).len(), 4);

    let mut whole = |text: &str, pattern: &str, mode| {
        query.text = pattern.into();
        query.mode = mode;
        find(&query, text)
    };
    assert_eq!(whole("$a $ab b$a $a", "$a", Mode::Normal), ["$a", "$a"]);
    assert_eq!(whole("ab abc abcd", "a?c|x", Mode::Wildcard), [""; 0]);
    assert_eq!(whole("ab abc abcd", "a??", Mode::Wildcard), ["abc"]);
    assert_eq!(
        whole("cat cats dog", "cat|dog", Mode::Regex),
        ["cat", "dog"]
    );
}

#[test]
fn look_around_and_backreferences_work() {
    assert_eq!(
        find(&query(r"(?<=€)\d+(?! kpl)", Mode::Regex), "€12 €5 kpl 7"),
        ["12"]
    );
    assert_eq!(
        find(&query(r"(\w)\1", Mode::Regex), "kukka tuuli"),
        ["kk", "uu"]
    );
}

#[test]
fn groups_can_be_used_in_the_replacement() {
    let swap = |replacement| replaced("key=value", Mode::Regex, r"(?<k>\w+)=(\w+)", replacement);
    assert_eq!(swap("$2=$1"), "value=key");
    assert_eq!(swap("${2}0 ${k} $&"), "value0 key key=value");
    assert_eq!(swap("$20"), "value0");
    assert_eq!(swap("$$1 $x ${none} $9 $"), "$1 $x ${none} $9 $");
    assert_eq!(swap(r"$1\n\t\\\q"), "key\r\n\t\\\\q");
    // Only a regular expression has groups.
    assert_eq!(replaced("a", Mode::Normal, "a", r"$0\n"), r"$0\n");
    assert_eq!(replaced("a", Mode::Extended, "a", r"$0\n"), "$0\r\n");
}

#[test]
fn replacing_changes_nothing_else() {
    let text = "a 1\r\nä 2\n😀 3\ra 4";
    assert_eq!(
        replaced(text, Mode::Normal, "a", "b"),
        "b 1\r\nä 2\n😀 3\rb 4"
    );
    assert_eq!(replaced(text, Mode::Regex, r"\d\n", "x"), "a xä x😀 xa 4");
    assert_eq!(
        replaced(text, Mode::Regex, "^", "> "),
        "> a 1\r\n> ä 2\n> 😀 3\r> a 4"
    );
    assert_eq!(
        replaced(text, Mode::Regex, "$", ";"),
        "a 1;\r\nä 2;\n😀 3;\ra 4;"
    );
    assert_eq!(replaced(text, Mode::Normal, "none", "x"), text);
}

#[test]
fn positions_are_counted_like_the_editor_does() {
    let text = "ä\tx\n😀x x\n\nx\n";
    let found = run(&query("x", Mode::Normal), text, None);
    let all = positions(text, &found);
    let starts: Vec<_> = all.iter().map(|p| (p.start_line, p.start_column)).collect();
    assert_eq!(starts, [(1, 3), (2, 3), (2, 5), (4, 1)]);
    for (position, found) in all.iter().zip(&found) {
        assert_eq!(offsets(text, position), found.range);
    }
    let across = run(&query(r"x\n\nx", Mode::Regex), text, None);
    let expected = Position {
        start_line: 2,
        start_column: 5,
        end_line: 4,
        end_column: 2,
    };
    assert_eq!(positions(text, &across), [expected]);
    // Positions past the ends are moved to them.
    let outside = Position {
        start_line: 3,
        start_column: 9,
        end_line: 99,
        end_column: 9,
    };
    assert_eq!(offsets(text, &outside), 13..text.len());
}

#[test]
fn the_preview_is_short() {
    let line = format!("    {}x{}\nnext", "ä".repeat(1000), "b".repeat(1000));
    let found = run(&query("x", Mode::Normal), &line, None);
    let preview = preview(&line, &found[0].range);
    assert_eq!(
        (preview.before.chars().count(), preview.after.len()),
        (60, 120)
    );

    let text = "  a b\nc d";
    let found = run(&query(r"b\nc", Mode::Regex), text, None);
    let preview = notepad_search::text::preview(text, &found[0].range);
    assert_eq!(
        (preview.before.as_str(), preview.text.as_str()),
        ("a ", "b⏎c")
    );
}

#[test]
fn bad_patterns_are_errors() {
    let error = |pattern: &str, mode| Searcher::new(&query(pattern, mode)).err();
    assert!(matches!(error("(", Mode::Regex), Some(Error::Pattern(_))));
    assert!(matches!(error("", Mode::Normal), Some(Error::Pattern(_))));
    assert!(error("(", Mode::Wildcard).is_none());

    // A pattern that would take practically forever is stopped.
    let searcher = Searcher::new(&query(r"(x+x+)+(?=y)\1z", Mode::Regex)).unwrap();
    let started = Instant::now();
    let result = searcher.find(&"x".repeat(60), None, 10, &RUN);
    assert!(matches!(result, Err(Error::Pattern(_))), "{result:?}");
    assert!(started.elapsed() < Duration::from_secs(20));
}

#[test]
fn searching_can_be_limited_and_cancelled() {
    let searcher = Searcher::new(&query("a", Mode::Normal)).unwrap();
    assert!(!searcher.find("aaa", None, 3, &RUN).unwrap().1);
    let (found, truncated) = searcher.find("aaaa", None, 3, &RUN).unwrap();
    assert_eq!((found.len(), truncated), (3, true));
    let cancelled = searcher.find("a", None, 3, &AtomicBool::new(true));
    assert_eq!(cancelled, Err(Error::Cancelled));
}

#[test]
fn large_texts_are_fast() {
    let line = format!("{}needle {}\n", "some words ".repeat(8), "ä".repeat(10));
    let text = line.repeat(10_000_000 / line.len());
    for (pattern, mode) in [
        ("needle", Mode::Normal),
        (r"nee\w+e\b", Mode::Regex),
        ("needle *", Mode::Wildcard),
    ] {
        for whole_word in [false, true] {
            let query = Query {
                whole_word,
                match_case: false,
                ..query(pattern, mode)
            };
            let started = Instant::now();
            let found = run(&query, &text, None);
            positions(&text, &found);
            let elapsed = started.elapsed();
            println!(
                "{pattern} {whole_word}: {} matches in {elapsed:?}",
                found.len()
            );
            assert!(elapsed < Duration::from_secs(20));
        }
    }
}

#[test]
fn folders_are_filtered() {
    let root = TempDir::new().unwrap();
    let files = [
        "a.txt",
        "b.MD",
        "sub/c.txt",
        "sub/skip/d.txt",
        ".hidden/e.txt",
        "big.txt",
    ];
    for file in files {
        let path = root.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            path,
            if file == "big.txt" {
                "x".repeat(100)
            } else {
                "x".into()
            },
        )
        .unwrap();
    }
    fs::write(root.path().join(".gitignore"), "c.txt\n").unwrap();

    let names = |change: &dyn Fn(&mut Folder)| {
        let mut folder = Folder {
            path: root.path().into(),
            filter: "*.txt".into(),
            subfolders: true,
            hidden: false,
            respect_ignore: false,
            max_size: 50,
        };
        change(&mut folder);
        let found = Mutex::new(Vec::new());
        let visit = |path: &Path| {
            let name = path.strip_prefix(root.path()).unwrap().to_str().unwrap();
            found.lock().unwrap().push(name.replace('\\', "/"));
        };
        walk(&folder, &RUN, visit, |error| panic!("{error}")).unwrap();
        let mut found = found.into_inner().unwrap();
        found.sort();
        found
    };
    assert_eq!(names(&|_| ()), ["a.txt", "sub/c.txt", "sub/skip/d.txt"]);
    assert_eq!(
        names(&|f| f.filter = "*.txt; *.md; !skip/".into())
            .last()
            .unwrap(),
        "sub/c.txt"
    );
    assert_eq!(
        names(&|f| f.filter = "!skip/".into()),
        ["a.txt", "b.MD", "sub/c.txt"]
    );
    assert_eq!(names(&|f| f.subfolders = false), ["a.txt"]);
    assert_eq!(names(&|f| f.hidden = true)[0], ".hidden/e.txt");
    assert_eq!(
        names(&|f| f.respect_ignore = true),
        ["a.txt", "sub/skip/d.txt"]
    );
    assert_eq!(names(&|f| f.max_size = 1000)[1], "big.txt");

    let missing = Folder {
        path: root.path().join("missing"),
        filter: String::new(),
        subfolders: true,
        hidden: true,
        respect_ignore: false,
        max_size: 1,
    };
    let result = walk(&missing, &RUN, |_| (), |_| ());
    assert!(matches!(result, Err(Error::Folder(_))));
}
