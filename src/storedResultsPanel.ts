import * as vscode from 'vscode';
import { type StoredResultItem, parseResultsTsv, TsvFileLoader } from './sidebarUtils';

type TreeNode = ResultSection | ResultEntry;

class ResultSection {
    constructor(
        public readonly label: string,
        public readonly icon: string,
        public readonly children: ResultEntry[],
    ) {}
}

class ResultEntry {
    constructor(public readonly item: StoredResultItem) {}
}

/** Registered in activate with copyStoredResultValue. */
export const COPY_RESULT_CMD = 'stata._copyStoredResultValue';

export async function copyStoredResultValue(payload?: { accessor?: unknown; value?: unknown }): Promise<void> {
    if (!payload || typeof payload.value !== 'string') {
        return;
    }
    await vscode.env.clipboard.writeText(payload.value);
    const label = typeof payload.accessor === 'string' ? payload.accessor : 'value';
    vscode.window.setStatusBarMessage(`Copied ${label} to clipboard`, 2500);
}

export class StoredResultsPanel implements vscode.TreeDataProvider<TreeNode> {
    private _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private sections: ResultSection[] = [];
    private readonly loader = new TsvFileLoader(parseResultsTsv, [], (groups) => {
        if (groups) {
            this.sections = groups.map(
                (g) => new ResultSection(g.label, g.icon, g.items.map((item) => new ResultEntry(item))),
            );
        }
        this._onDidChangeTreeData.fire();
    });

    refreshFromFile(resultsPath: string): void {
        this.loader.load(resultsPath);
    }

    getTreeItem(element: TreeNode): vscode.TreeItem {
        if (element instanceof ResultSection) {
            const item = new vscode.TreeItem(
                `${element.label} (${element.children.length})`,
                vscode.TreeItemCollapsibleState.Expanded,
            );
            item.iconPath = new vscode.ThemeIcon(element.icon);
            return item;
        }

        const { item: entry } = element;
        const treeItem = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.None);
        treeItem.description = entry.formattedValue;
        treeItem.tooltip = `${entry.accessor} = ${entry.value || '(empty)'}\nClick to copy value`;
        treeItem.iconPath = entry.isScalar
            ? new vscode.ThemeIcon('symbol-number')
            : new vscode.ThemeIcon('symbol-text');
        treeItem.command = {
            command: COPY_RESULT_CMD,
            title: 'Copy Value',
            arguments: [{ accessor: entry.accessor, value: entry.value }],
        };
        return treeItem;
    }

    getChildren(element?: TreeNode): TreeNode[] {
        if (!element) {
            return this.sections;
        }
        if (element instanceof ResultSection) {
            return element.children;
        }
        return [];
    }

    dispose(): void {
        this.loader.dispose();
        this._onDidChangeTreeData.dispose();
    }
}
