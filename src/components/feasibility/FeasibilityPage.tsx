import { invoke } from "@tauri-apps/api/core";
import { Button, Space, Table, Typography } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import { monaco } from "../../utilities/app/Monaco";
import type { CommonProps } from "../Types";
import { type Measurement, runMeasurements } from "./Measurements";

type FeasibilityPageProps = { darkMode: boolean } & CommonProps;

/** A temporary page that tests whether Monaco and Tauri are fast enough together. Removed after phase 0. */
let FeasibilityPage = ({ className, id, darkMode }: FeasibilityPageProps) => {
    const container = React.useRef<HTMLDivElement>(null);
    const editor = React.useRef<monaco.editor.IStandaloneCodeEditor>(null);
    const started = React.useRef(false);
    const startupTime = React.useRef(-1);
    const [results, setResults] = React.useState<Measurement[]>([]);
    const [running, setRunning] = React.useState(false);
    const [lastKey, setLastKey] = React.useState("");

    const run = React.useCallback(async () => {
        if (editor.current === null) {
            return;
        }
        setRunning(true);
        try {
            const finished = await runMeasurements(editor.current, startupTime.current, setResults);
            await invoke("bench_report", { results: finished });
        } finally {
            setRunning(false);
        }
    }, []);

    React.useEffect(() => {
        if (container.current === null) {
            return;
        }
        const model = monaco.editor.createModel(instructions, "plaintext");
        const instance = monaco.editor.create(container.current, { model, automaticLayout: true });
        performance.mark("editor-created");
        editor.current = instance;
        if (startupTime.current < 0) {
            void invoke<number>("bench_uptime").then(value => {
                startupTime.current = value;
            });
        }
        const keyListener = instance.onKeyDown(({ browserEvent: e }) => {
            setLastKey(`key=${e.key} code=${e.code} ctrl=${e.ctrlKey} alt=${e.altKey}`);
        });

        // Deferred, so the first mount of React's strict mode doesn't start a run on an editor being disposed.
        const timer = setTimeout(() => {
            void invoke<boolean>("bench_autorun").then(autorun => {
                if (autorun && !started.current) {
                    started.current = true;
                    void run();
                }
            });
        }, 500);

        return () => {
            clearTimeout(timer);
            keyListener.dispose();
            instance.dispose();
            model.dispose();
            editor.current = null;
        };
    }, [run]);

    React.useEffect(() => {
        monaco.editor.setTheme(darkMode ? "vs-dark" : "vs");
    }, [darkMode]);

    return (
        <div
            id={id}
            className={classNames("FeasibilityPage", className)}
        >
            <div
                className="editor"
                ref={container}
            />
            <div className="results">
                <Space>
                    <Button
                        type="primary"
                        loading={running}
                        onClick={run}
                    >
                        Measure
                    </Button>
                    <Typography.Text code>{lastKey}</Typography.Text>
                </Space>
                <Table
                    size="small"
                    rowKey="name"
                    columns={columns}
                    dataSource={results}
                    pagination={false}
                />
            </div>
        </div>
    );
};

FeasibilityPage = styled(FeasibilityPage)`
    display: flex;
    flex: 1;
    min-height: 0;
    .editor {
        flex: 1;
        min-width: 0;
    }
    .results {
        width: 480px;
        overflow: auto;
        padding: 8px;
    }
`;

const instructions = `Phase 0: test these by hand.

1. Type with AltGr:      @ £ $ { [ ] } \\ | ~ €
2. Type with dead keys:  ä ö å é è ê ñ ü ~ ^
3. Copy, cut and paste inside the editor, and to and from another program
4. Undo and redo:        Ctrl+Z, Ctrl+Y
5. Scroll and select with the mouse

Write here:

`;

const columns = [
    { title: "Measurement", dataIndex: "name" },
    {
        title: "Result",
        key: "result",
        render: (_: unknown, row: Measurement) => `${row.value} ${row.unit}`,
    },
];

export { FeasibilityPage };
