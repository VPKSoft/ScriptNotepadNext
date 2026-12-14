import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/languages/features/css/css.worker?worker";
import HtmlWorker from "monaco-editor/languages/features/html/html.worker?worker";
import JsonWorker from "monaco-editor/languages/features/json/json.worker?worker";
import TsWorker from "monaco-editor/languages/features/typescript/ts.worker?worker";

// Vite bundles each worker as a separate file, so nothing is loaded from the network.
self.MonacoEnvironment = {
    getWorker: (_workerId: string, label: string) => {
        switch (label) {
            case "typescript":
            case "javascript":
                return new TsWorker();
            case "json":
                return new JsonWorker();
            case "css":
            case "scss":
            case "less":
                return new CssWorker();
            case "html":
            case "handlebars":
            case "razor":
                return new HtmlWorker();
            default:
                return new EditorWorker();
        }
    },
};

export { monaco };
