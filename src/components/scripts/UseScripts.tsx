import { Button, notification } from "antd";
import * as React from "react";
import type { ScriptTarget, Workspace } from "../../editor/Workspace";
import { errorText, type LocalizeFunction } from "../../localization/Localization";
import {
    type Failure,
    type RunResult,
    type Script,
    type ScriptTemplate,
    scriptBackend,
} from "../../scripts/ScriptBackend";
import { eolText } from "../../scripts/Text";
import { type CommandOptions, runTextCommand, type TextCommand } from "../../scripts/TextCommands";
import { cancelTypeScript, runTypeScript } from "../../scripts/TypeScriptRunner";

/** The time a TypeScript script may run. Command scripts have the same limit in the backend. */
const TIMEOUT = 30_000;
/** A script that takes longer shows a notification with a button that stops it. */
const RUNNING_DELAY = 700;
const RUNNING_KEY = "script-running";
const SHOWN_ERRORS = 5;

type UseScriptsProps = {
    workspace: React.RefObject<Workspace | null>;
    translate: LocalizeFunction;
};

export const useScripts = ({ workspace, translate }: UseScriptsProps) => {
    const [api, contextHolder] = notification.useNotification({ stack: { threshold: 3 } });
    const [scripts, setScripts] = React.useState<Script[]>([]);
    const [folder, setFolder] = React.useState<string>();
    const running = React.useRef(false);

    const refresh = React.useCallback(async () => {
        try {
            const list = await scriptBackend.list();
            setFolder(list.folder);
            setScripts(previous =>
                JSON.stringify(previous) === JSON.stringify(list.scripts) ? previous : list.scripts
            );
        } catch (error) {
            api.error({ title: errorText(error, translate), duration: 0 });
        }
    }, [api, translate]);

    React.useEffect(() => {
        void refresh();
        const onFocus = () => void refresh();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [refresh]);

    const showScript = React.useCallback(
        async (script: Script, line: number, column: number, failure: Failure) => {
            const current = workspace.current;
            if (current !== null && (await current.showFileAt(script.path, line, column))) {
                current.markErrors(script.path, failure.errors);
            }
        },
        [workspace]
    );

    const showFailure = React.useCallback(
        (script: Script, failure: Failure) => {
            const { kind, errors, line } = failure;
            const message = errorText(failure, translate);
            const { name } = script;
            if (kind === "cancelled") {
                return;
            }
            // The errors are marked in the script's tab, if it is open.
            workspace.current?.markErrors(script.path, errors);
            const where = errors[0] ?? (line === null ? undefined : { line, column: 1 });
            const description =
                errors.length > 0 ? (
                    <div className="ScriptErrors">
                        {errors.slice(0, SHOWN_ERRORS).map(error => (
                            <div key={`${error.line}:${error.column}:${error.message}`}>
                                {translate("scriptErrorAt", undefined, { line: error.line, column: error.column })}{" "}
                                {error.message}
                            </div>
                        ))}
                        {errors.length > SHOWN_ERRORS && (
                            <div>
                                {translate("scriptMoreErrors", undefined, { count: errors.length - SHOWN_ERRORS })}
                            </div>
                        )}
                    </div>
                ) : line === null ? (
                    message
                ) : (
                    `${translate("scriptLine", undefined, { line })} ${message}`
                );
            const key = `script-failed:${script.path}`;
            api.error({
                key,
                title: translate(kind === "compile" ? "scriptHasErrors" : "scriptFailed", undefined, { name }),
                description,
                duration: 0,
                actions: where !== undefined && (
                    <Button
                        size="small"
                        onClick={() => {
                            api.destroy(key);
                            void showScript(script, where.line, where.column, failure);
                        }}
                    >
                        {translate("showScript")}
                    </Button>
                ),
            });
        },
        [api, translate, workspace, showScript]
    );

    /** Runs something on each selection or all of the text, and replaces them with the results. */
    const change = React.useCallback(
        async (
            name: string,
            produce: (target: ScriptTarget) => Promise<RunResult>,
            onFailure: (failure: Failure) => void
        ) => {
            const current = workspace.current;
            const target = current?.scriptTarget();
            if (current === null || target === undefined) {
                return;
            }
            if (running.current) {
                api.warning({ title: translate("scriptAlreadyRunning") });
                return;
            }
            running.current = true;
            const stop = () => {
                cancelTypeScript();
                void scriptBackend.cancel();
            };
            const timer = setTimeout(() => {
                api.info({
                    key: RUNNING_KEY,
                    title: translate("scriptRunning", undefined, { name }),
                    duration: 0,
                    closable: false,
                    actions: (
                        <Button
                            size="small"
                            onClick={stop}
                        >
                            {translate("stop")}
                        </Button>
                    ),
                });
            }, RUNNING_DELAY);
            try {
                const result = await produce(target);
                if (result.kind === "failed") {
                    onFailure(result.failure);
                } else if (!(await current.applyScript(target, result.texts))) {
                    api.warning({ title: translate("scriptTextChanged", undefined, { name }), duration: 10 });
                }
            } catch (error) {
                api.error({ title: name, description: errorText(error, translate), duration: 0 });
            } finally {
                clearTimeout(timer);
                api.destroy(RUNNING_KEY);
                running.current = false;
                current.focus();
            }
        },
        [api, translate, workspace]
    );

    const run = React.useCallback(
        async (path: string) => {
            const script = scripts.find(script => script.path === path);
            if (script === undefined) {
                return;
            }
            await change(
                script.name,
                async target => {
                    // The tab of the script may have changes that haven't been saved.
                    const code = await workspace.current?.openText(script.path);
                    const texts = target.parts.map(part => part.text);
                    if (script.language === "command") {
                        const tab = { file: target.path, eol: target.eol, languageId: target.languageId };
                        return await scriptBackend.run(script.path, code, texts, tab);
                    }
                    const source = code ?? (await scriptBackend.read(script.path));
                    const inputs = texts.map(text => ({
                        text,
                        eol: eolText[target.eol],
                        selected: target.selected,
                        fileName: target.path,
                        languageId: target.languageId,
                    }));
                    return await runTypeScript(source, script.path.toLowerCase().endsWith(".js"), inputs, TIMEOUT);
                },
                failure => showFailure(script, failure)
            );
        },
        [scripts, change, showFailure, workspace]
    );

    const runText = React.useCallback(
        async (command: TextCommand, options: Omit<CommandOptions, "eol">) => {
            await change(
                translate(command),
                async target => {
                    try {
                        // The texts have "\n" as the line ending; the results get the tab's.
                        const texts = target.parts.map(part =>
                            runTextCommand(command, part.text, { ...options, eol: "lf" })
                        );
                        return { kind: "done", texts };
                    } catch (error) {
                        const message = errorText(error, translate);
                        return { kind: "failed", failure: { kind: "runtime", message, errors: [], line: null } };
                    }
                },
                failure => api.error({ title: translate(command), description: failure.message, duration: 10 })
            );
        },
        [api, change, translate]
    );

    const create = React.useCallback(
        async (template: ScriptTemplate, name: string) => {
            try {
                const path = await scriptBackend.create(template, name);
                await refresh();
                workspace.current?.openFiles([path]);
            } catch (error) {
                api.error({ title: errorText(error, translate), duration: 0 });
            }
        },
        [api, refresh, workspace, translate]
    );

    const openFolder = React.useCallback(() => {
        scriptBackend.openFolder().catch(error => api.error({ title: errorText(error, translate), duration: 0 }));
    }, [api, translate]);

    return { scripts, folder, refresh, run, runText, create, openFolder, contextHolder };
};

export type Scripts = ReturnType<typeof useScripts>;
