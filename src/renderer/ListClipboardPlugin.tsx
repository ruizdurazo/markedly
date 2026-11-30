import {
  $getClipboardDataFromSelection,
  copyToClipboard,
  setLexicalClipboardDataTransfer,
  type LexicalClipboardData,
} from "@lexical/clipboard";
import { $isListItemNode, $isListNode, type ListItemNode } from "@lexical/list";
import { $convertSelectionToMarkdownString } from "@lexical/markdown";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $findMatchingParent } from "@lexical/utils";
import {
  $addUpdateTag,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_HIGH,
  COPY_COMMAND,
  CUT_COMMAND,
  CUT_TAG,
  INTERNAL_$expandSelectionToWholeDocument,
  type LexicalEditor,
  type LexicalNode,
  type RangeSelection,
} from "lexical";
import { useEffect } from "react";
import { MARKDOWN_TRANSFORMERS } from "./markdown-transformers";

const LIST_LINE = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\S/;
const HAS_LIST_LINE = /(?:^|\n)[ \t]*(?:[-+*]|\d+[.)])[ \t]+\S/;

function listItemFromNode(node: LexicalNode): ListItemNode | null {
  if ($isListItemNode(node)) return node;
  const parent = $findMatchingParent(node, $isListItemNode);
  return $isListItemNode(parent) ? parent : null;
}

/** A list item whose only child is a nested list. It carries depth, not text. */
function isListWrapper(item: ListItemNode): boolean {
  const first = item.getFirstChild();
  return $isListNode(first) && item.getChildrenSize() === 1;
}

function touchedListItems(selection: RangeSelection): ListItemNode[] {
  const items: ListItemNode[] = [];
  const seen = new Set<string>();
  for (const node of selection.getNodes()) {
    const item = listItemFromNode(node);
    if (item == null || isListWrapper(item) || seen.has(item.getKey())) continue;
    seen.add(item.getKey());
    items.push(item);
  }
  return items;
}

function selectionInsideItem(
  selection: RangeSelection,
  item: ListItemNode,
): boolean {
  const contains = (node: LexicalNode) => item.is(node) || item.isParentOf(node);
  return (
    contains(selection.anchor.getNode()) && contains(selection.focus.getNode())
  );
}

function coversEntireItem(item: ListItemNode, selection: RangeSelection): boolean {
  const selected = selection.getTextContent().replace(/\n+$/, "");
  const full = item.getTextContent().replace(/\n+$/, "");
  return selected === full;
}

/**
 * Export indents each item from the document root. A copied nested section
 * should keep the depth between its own items and paste flush, so strip the
 * indent every line shares when the fragment is only list items.
 */
function dedentListFragment(markdown: string): string {
  const lines = markdown.split("\n");
  let min = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim() === "") continue;
    if (!LIST_LINE.test(line)) return markdown;
    const indent = /^[ \t]*/.exec(line);
    min = Math.min(min, indent ? indent[0].length : 0);
  }
  if (!Number.isFinite(min) || min === 0) return markdown;
  return lines
    .map((line) => (line.trim() === "" ? line : line.slice(min)))
    .join("\n");
}

/**
 * Markdown for a selection that covers list items, or null when the selection
 * is only part of a single item. A partial slice stays plain text so copying
 * a few words does not invent a bullet.
 */
export function $markdownForListSelection(
  selection: RangeSelection,
): string | null {
  const items = touchedListItems(selection);
  if (items.length === 0) return null;
  if (
    items.length === 1 &&
    selectionInsideItem(selection, items[0]) &&
    !coversEntireItem(items[0], selection)
  ) {
    return null;
  }
  const markdown = dedentListFragment(
    $convertSelectionToMarkdownString(MARKDOWN_TRANSFORMERS, selection)
      .replace(/^\n+/, "")
      .replace(/\n+$/, ""),
  );
  if (!HAS_LIST_LINE.test(markdown)) return null;
  return markdown;
}

function $listClipboardData(): LexicalClipboardData | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return null;
  const markdown = $markdownForListSelection(selection);
  if (markdown == null) return null;
  const data = $getClipboardDataFromSelection(selection);
  data["text/plain"] = markdown;
  return data;
}

function writeListClipboard(
  editor: LexicalEditor,
  event: ClipboardEvent | KeyboardEvent | null,
  data: LexicalClipboardData,
): boolean {
  if (event instanceof ClipboardEvent) {
    const clipboardData = event.clipboardData;
    if (clipboardData == null) return false;
    event.preventDefault();
    setLexicalClipboardDataTransfer(clipboardData, data);
    return true;
  }
  void copyToClipboard(editor, null, data);
  return true;
}

/**
 * Lexical's plain-text clipboard is the item text with the marker and the
 * indent removed. Paste in this editor reads only that plain text, so write
 * the markdown for the selection instead. Cut has to do the same: it copies
 * on its own path, then deletes.
 */
export function ListClipboardPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const copy = editor.registerCommand(
      COPY_COMMAND,
      (event) => {
        const data = $listClipboardData();
        if (data == null) return false;
        return writeListClipboard(editor, event, data);
      },
      COMMAND_PRIORITY_HIGH,
    );
    const cut = editor.registerCommand(
      CUT_COMMAND,
      (event) => {
        const selection = $getSelection();
        if (
          !$isRangeSelection(selection) ||
          selection.isCollapsed() ||
          $markdownForListSelection(selection) == null
        ) {
          return false;
        }
        INTERNAL_$expandSelectionToWholeDocument(selection);
        const data = $listClipboardData();
        if (data == null || !writeListClipboard(editor, event, data)) {
          return false;
        }
        $addUpdateTag(CUT_TAG);
        const current = $getSelection();
        if ($isRangeSelection(current)) current.removeText();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    return () => {
      copy();
      cut();
    };
  }, [editor]);
  return null;
}
