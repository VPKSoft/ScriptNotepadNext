import { Input, Modal, Select, Tabs } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import type { SessionInfo, SessionView } from "../../editor/Backend";
import { Workspace, type WorkspaceOptions } from "../../editor/Workspace";
import { useTranslate } from "../../localization/Localization";
import { monaco } from "../../utilities/app/Monaco";
import type { useNotify } from "../../utilities/app/Notify";
import type { CommonProps } from "../Types";

/** The actions the menu and the window can start. */
export type EditorHandle = {
    newTab: () => void;
    closeTab: () => void;
    reopenTab: () => void;
    newSession: () => void;
    renameSession: () => void;
    /** Saves everything; rejects if something couldn't be saved. */
    save: () => Promise<void>;
    /** Saves everything and stops editing. If it fails, editing can continue. */
    saveAndStop: () => Promise<void>;
};

type EditorPageProps = {
    darkMode: boolean;
    notify: ReturnType<typeof useNotify>[1];
    ref?: React.Ref<EditorHandle>;
} & CommonProps;

type NameDialog = { kind: "new" | "rename"; name: string };

const EditorPageComponent = ({ className, darkMode, notify, ref }: EditorPageProps) => {
    const { translate } = useTranslate();
    const container = React.useRef<HTMLDivElement>(null);
    const workspace = React.useRef<Workspace>(null);
    const [session, setSession] = React.useState<SessionView>();
    const [sessions, setSessions] = React.useState<SessionInfo[]>([]);
    const [dialog, setDialog] = React.useState<NameDialog>();

    // The workspace is created only once, so it gets the latest callbacks through a ref.
    const options = React.useRef<WorkspaceOptions>(null);
    options.current = {
        defaultSessionName: () => translate("defaultSession"),
        newTabTitle: number => translate("newTabTitle", undefined, { number }),
        onChange: (newSession, newSessions) => {
            setSession(newSession);
            setSessions(newSessions);
        },
        onError: error => notify("error", error instanceof Error ? error : String(error), 0),
        onRecovery: ({ recoveredTabs }) =>
            notify("warning", translate("sessionRecovered", undefined, { count: recoveredTabs }), 0),
    };

    React.useEffect(() => {
        const element = container.current;
        if (element === null) {
            return;
        }
        let close = () => undefined as void;
        // Deferred, because React's strict mode mounts twice in development and only the second one should open the
        // session.
        const timer = setTimeout(() => {
            const editor = monaco.editor.create(element, { model: null, automaticLayout: true });
            const current = () => options.current as WorkspaceOptions;
            const created = new Workspace(editor, {
                defaultSessionName: () => current().defaultSessionName(),
                newTabTitle: number => current().newTabTitle(number),
                onChange: (newSession, newSessions) => current().onChange(newSession, newSessions),
                onError: error => current().onError(error),
                onRecovery: recovery => current().onRecovery(recovery),
            });
            workspace.current = created;
            void created.open();

            // The user may shut down the computer after moving to another program.
            const save = () => void created.save().catch(error => current().onError(error));
            window.addEventListener("blur", save);
            close = () => {
                window.removeEventListener("blur", save);
                workspace.current = null;
                created.dispose();
                editor.dispose();
            };
        });
        return () => {
            clearTimeout(timer);
            close();
        };
    }, []);

    React.useEffect(() => {
        monaco.editor.setTheme(darkMode ? "vs-dark" : "vs");
    }, [darkMode]);

    React.useImperativeHandle(
        ref,
        () => ({
            newTab: () => void workspace.current?.addTab(),
            closeTab: () => void workspace.current?.closeTab(),
            reopenTab: () => void workspace.current?.reopenTab(),
            newSession: () => setDialog({ kind: "new", name: "" }),
            renameSession: () => setDialog({ kind: "rename", name: session?.name ?? "" }),
            save: async () => workspace.current?.save(),
            saveAndStop: async () => workspace.current?.saveAndStop(),
        }),
        [session?.name]
    );

    const onEdit = React.useCallback((target: unknown, action: "add" | "remove") => {
        if (action === "add") {
            void workspace.current?.addTab();
        } else {
            void workspace.current?.closeTab(target as string);
        }
    }, []);

    const onDialogOk = React.useCallback(() => {
        const name = dialog?.name.trim();
        if (dialog === undefined || name === undefined || name.length === 0) {
            return;
        }
        setDialog(undefined);
        if (dialog.kind === "new") {
            void workspace.current?.createSession(name);
        } else {
            void workspace.current?.renameSession(name);
        }
    }, [dialog]);

    const tabs = React.useMemo(
        () => session?.tabs.map(tab => ({ key: tab.id, label: tab.title || translate("recoveredTab") })),
        [session, translate]
    );

    return (
        <div className={classNames("EditorPage", className)}>
            <Tabs
                type="editable-card"
                size="small"
                activeKey={session?.active ?? undefined}
                items={tabs}
                onChange={id => void workspace.current?.activateTab(id)}
                onEdit={onEdit}
                tabBarExtraContent={
                    <Select
                        size="small"
                        className="session"
                        aria-label={translate("session")}
                        value={session?.id}
                        options={sessions.map(({ id, name }) => ({ value: id, label: name }))}
                        onChange={id => void workspace.current?.switchSession(id)}
                    />
                }
            />
            <div className="editor" ref={container} />
            <Modal
                open={dialog !== undefined}
                title={translate(dialog?.kind === "rename" ? "renameSession" : "newSession")}
                okText={translate("ok")}
                cancelText={translate("cancel")}
                okButtonProps={{ disabled: dialog?.name.trim().length === 0 }}
                onOk={onDialogOk}
                onCancel={() => setDialog(undefined)}
                destroyOnHidden
            >
                <Input
                    autoFocus
                    aria-label={translate("sessionName")}
                    placeholder={translate("sessionName")}
                    value={dialog?.name ?? ""}
                    onChange={e => setDialog(value => value && { ...value, name: e.target.value })}
                    onPressEnter={onDialogOk}
                />
            </Modal>
        </div>
    );
};

const EditorPage = styled(EditorPageComponent)`
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    .ant-tabs-nav {
        margin-bottom: 0;
    }
    .editor {
        flex: 1;
        min-height: 0;
    }
    .session {
        min-width: 120px;
        margin-left: 8px;
    }
`;

export { EditorPage };
