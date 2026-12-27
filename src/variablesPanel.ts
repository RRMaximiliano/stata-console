import * as vscode from 'vscode';
import { escapeMarkdown } from './htmlUtils';
import {
    type StataVariableInfo,
    type VariableSortMode,
    classifyVariableKind,
    filterAndSortVariables,
    parseVarsTsv,
    TsvFileLoader,
} from './sidebarUtils';

class VariablesControlNode {
    readonly kind = 'control' as const;
}

type VariablesTreeNode = StataVariableInfo | VariablesControlNode;

/** Registered in activate; runs promptFilterOrSort. */
export const FILTER_SORT_CMD = 'stata._variablesFilterSort';

function isControlNode(node: VariablesTreeNode): node is VariablesControlNode {
    return (node as VariablesControlNode).kind === 'control';
}

export class VariablesPanel implements vscode.TreeDataProvider<VariablesTreeNode> {
    private _onDidChangeTreeData = new vscode.EventEmitter<VariablesTreeNode | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private variables: StataVariableInfo[] = [];
    private filterQuery = '';
    private sortMode: VariableSortMode = 'order';
    private readonly controlNode = new VariablesControlNode();
    private readonly loader = new TsvFileLoader(parseVarsTsv, [], (variables) => {
        if (variables) { this.variables = variables; }
        this._onDidChangeTreeData.fire();
    });

    /** The dataset's variable names in dataset order, for completion. */
    get variableNames(): string[] {
        return this.variables.map((v) => v.name);
    }

    refreshFromFile(varsPath: string): void {
        this.loader.load(varsPath);
    }

    setFilter(query: string): void {
        this.filterQuery = query;
        this._onDidChangeTreeData.fire();
    }

    setSortMode(mode: VariableSortMode): void {
        this.sortMode = mode;
        this._onDidChangeTreeData.fire();
    }

    async promptFilterOrSort(): Promise<void> {
        const items: (vscode.QuickPickItem & { action: string })[] = [
            {
                label: '$(search) Filter variables\u2026',
                description: this.filterQuery ? `Current: "${this.filterQuery}"` : 'Match name, label, type, or format',
                action: 'filter',
            },
        ];
        if (this.filterQuery) {
            items.push({
                label: '$(clear-all) Clear filter',
                description: `Show all ${this.variables.length} variables`,
                action: 'clearFilter',
            });
        }
        items.push(
            {
                label: `${this.sortMode === 'order' ? '$(check) ' : ''}Sort: Dataset order`,
                description: 'Original Stata variable order',
                action: 'sortOrder',
            },
            {
                label: `${this.sortMode === 'name' ? '$(check) ' : ''}Sort: Name (A\u2013Z)`,
                description: 'Alphabetical by variable name',
                action: 'sortName',
            },
            {
                label: `${this.sortMode === 'type' ? '$(check) ' : ''}Sort: Type`,
                description: 'Group numeric, date/time, and string variables',
                action: 'sortType',
            },
        );

        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Filter or sort Stata variables',
        });
        if (!picked) {
            return;
        }

        if (picked.action === 'filter') {
            const value = await vscode.window.showInputBox({
                prompt: 'Filter variables by name, label, type, or format (leave empty to clear)',
                value: this.filterQuery,
                placeHolder: 'e.g. price, %td, str',
            });
            if (value !== undefined) {
                this.setFilter(value);
            }
        } else if (picked.action === 'clearFilter') {
            this.setFilter('');
        } else if (picked.action === 'sortOrder') {
            this.setSortMode('order');
        } else if (picked.action === 'sortName') {
            this.setSortMode('name');
        } else if (picked.action === 'sortType') {
            this.setSortMode('type');
        }
    }

    getTreeItem(node: VariablesTreeNode): vscode.TreeItem {
        if (isControlNode(node)) {
            const filteredCount = filterAndSortVariables(this.variables, this.filterQuery, this.sortMode).length;
            const hasActiveFilter = this.filterQuery.trim().length > 0;
            const sortBadge = this.sortMode === 'name' ? 'A\u2013Z' : this.sortMode === 'type' ? 'By type' : '';
            const parts: string[] = [];
            if (hasActiveFilter) {
                parts.push(`${filteredCount}/${this.variables.length} matching "${this.filterQuery.trim()}"`);
            } else {
                parts.push(`${this.variables.length} ${this.variables.length === 1 ? 'var' : 'vars'}`);
            }
            if (sortBadge) {
                parts.push(sortBadge);
            }

            const item = new vscode.TreeItem('Filter / Sort', vscode.TreeItemCollapsibleState.None);
            item.description = parts.join(' \u2022 ');
            item.iconPath = new vscode.ThemeIcon(hasActiveFilter || sortBadge ? 'filter-filled' : 'filter');
            item.tooltip = 'Click to filter or sort variables';
            item.command = {
                command: FILTER_SORT_CMD,
                title: 'Filter or Sort Variables',
            };
            return item;
        }

        const v = node;
        const item = new vscode.TreeItem(v.name, vscode.TreeItemCollapsibleState.None);
        item.description = v.label || `${v.type} (${v.format})`;

        const mdLines = [
            `**${escapeMarkdown(v.name)}**`,
            `- Type: \`${v.type.replace(/`/g, '')}\``,
            `- Format: \`${v.format.replace(/`/g, '')}\``,
        ];
        if (v.label) {
            mdLines.push(`- Label: ${escapeMarkdown(v.label)}`);
        }
        const tooltip = new vscode.MarkdownString(mdLines.join('\n'));
        tooltip.isTrusted = false;
        tooltip.supportHtml = false;
        item.tooltip = tooltip;

        item.iconPath = this.getVariableIcon(v.type, v.format);
        item.command = {
            command: 'stata.insertVariable',
            title: 'Insert Variable',
            arguments: [v.name],
        };
        return item;
    }

    getChildren(): VariablesTreeNode[] {
        if (this.variables.length === 0) {
            return [];
        }
        const displayed = filterAndSortVariables(this.variables, this.filterQuery, this.sortMode);
        return [this.controlNode, ...displayed];
    }

    private getVariableIcon(type: string, format: string): vscode.ThemeIcon {
        const kind = classifyVariableKind(type, format);
        switch (kind) {
            case 'date':
                return new vscode.ThemeIcon('calendar');
            case 'string':
                return new vscode.ThemeIcon('symbol-string');
            case 'numeric':
                return new vscode.ThemeIcon('symbol-number');
            default:
                return new vscode.ThemeIcon('symbol-variable');
        }
    }

    dispose(): void {
        this.loader.dispose();
        this._onDidChangeTreeData.dispose();
    }
}
