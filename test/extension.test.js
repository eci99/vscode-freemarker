const assert = require('assert');
const Module = require('module');
const { createFakeJava } = require('./fake-java');

const files = new Map([
  ['/virtual/work/pages/main.ftl', [
    '<#import "../lib/cards.ftl" as cards>',
    '<#import "../lib/toolkit.ftl" as toolkit>',
    '<#import "../lib/cards.ftl" as _privateCards>',
    '<#include "shared.ftl">',
    '<#assign pageTitle = "Home">',
    '<#assign greeting>\n  Hello World\n</#assign>',
    '<#assign settings = {"editor": {"fontSize": 14}}>',
    '${pageTitle}',
    '${greeting}',
    '${settings.editor.fontSize}',
    '${settings.editor.fontSize}',
    '${cards.total}',
    '${cards.total(1)}',
    '<@cards._hidden />',
    '${cards._hiddenFunction(1)}',
    '${cards._internal}',
    '<#list products as product>${product}</#list>',
    '<@cards.render>card</@cards.render>',
    '${cards.salutation}',
    '<@toolkit.nested.render />',
    '<@toolkit.included />',
    '<@toolkit._privateNested.render />',
    '${toolkit.nested.label}',
    '${cards.theme}',
    '${cards.theme}',
    '<@layout />',
    '<@layout>content</@layout>'
  ].join('\n')],
  ['/virtual/work/lib/cards.ftl', [
    '<#import "nested.ftl" as nested>',
    '<#-- Renders a card with configurable styling.\n\nInternal implementation note. -->',
    '<#macro render title className="button"><#local macroOnly = "hidden"><#import "nested.ftl" as hiddenNamespace>card</#macro>',
    '<#macro _hidden>secret</#macro>',
    '<#function _hiddenFunction value>value</#function>',
    '<#macro _helper><#return></#macro>',
    '<#macro publicHelper><@_helper /></#macro>',
    '<#-- Calculates a total from the supplied values. -->',
    '<#function total items precision=2 label="compact"><#local functionOnly = "hidden">1</#function>',
    '<#assign salutation>\n  Hello World\n</#assign> <#-- Greeting shown to the visitor. -->',
    '<#-- The selected theme color. -->',
    '<#assign theme = "blue">',
    '<#assign _internal = "secret">'
  ].join('\n')],
  ['/virtual/work/lib/toolkit.ftl', [
    '<#import "nested.ftl" as nested>',
    '<#import "nested.ftl" as _privateNested>',
    '<#include "toolkit-shared.ftl">'
  ].join('\n')],
  ['/virtual/work/lib/nested.ftl', [
    '<#macro render>nested</#macro>',
    '<#function funcTest wert fallback="standard">wert</#function>',
    '<#assign label = "Nested">'
  ].join('\n')],
  ['/virtual/work/lib/toolkit-shared.ftl', '<#macro included>included</#macro>'],
  ['/virtual/work/lib/config.ftl', '<#assign settings = {"editor": {"fontSize": 14}}>'],
  ['/virtual/work/pages/shared.ftl', '<#macro layout>layout</#macro>'],
  ['/virtual/work/pages/caller.ftl', '<#import "../lib/cards.ftl" as cards><@cards.render title="A" className="b" /><@cards.render title="C" />']
]);

function uri(fsPath) {
  return { fsPath, scheme: 'file' };
}

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

class Range {
  constructor(start, end, endLine, endCharacter) {
    this.start = typeof start === 'number' ? new Position(start, end) : start;
    this.end = typeof start === 'number' ? new Position(endLine, endCharacter) : end;
  }

  get isEmpty() {
    return this.start.line === this.end.line && this.start.character === this.end.character;
  }
}

class Location {
  constructor(targetUri, range) {
    this.uri = targetUri;
    this.range = range;
  }
}

class Hover {
  constructor(contents, range) {
    this.contents = Array.isArray(contents) ? contents : [contents];
    this.range = range;
  }
}

class DocumentSymbol {
  constructor(name, detail, kind, range, selectionRange) {
    this.name = name;
    this.detail = detail;
    this.kind = kind;
    this.range = range;
    this.selectionRange = selectionRange;
    this.children = [];
  }
}

class Diagnostic {
  constructor(range, message, severity) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

class Document {
  constructor(targetUri, text) {
    this.uri = targetUri;
    this.text = text;
    this.languageId = 'freemarker';
  }

  getText(range) {
    if (!range) return this.text;
    const startOffset = this.offsetAt(range.start);
    const endOffset = this.offsetAt(range.end);
    return this.text.slice(startOffset, endOffset);
  }

  lineAt(line) {
    const text = this.text.split('\n')[line];
    return { text, range: new Range(new Position(line, 0), new Position(line, text.length)) };
  }

  get lineCount() {
    return this.text.split('\n').length;
  }

  offsetAt(position) {
    const lines = this.text.split('\n');
    let offset = 0;
    for (let line = 0; line < position.line; line += 1) offset += lines[line].length + 1;
    return offset + position.character;
  }

  positionAt(targetOffset) {
    const prefix = this.text.slice(0, targetOffset);
    const lines = prefix.split('\n');
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  }

  getWordRangeAtPosition(position, regex = /[A-Za-z_][A-Za-z0-9_]*/) {
    const lines = this.text.split('\n');
    const line = lines[position.line];
    if (!line) return undefined;
    let match;
    const re = new RegExp(regex.source, 'g');
    while ((match = re.exec(line)) !== null) {
      if (position.character >= match.index && position.character <= match.index + match[0].length) {
        return new Range(
          new Position(position.line, match.index),
          new Position(position.line, match.index + match[0].length)
        );
      }
    }
    return undefined;
  }
}

const providers = {};
const settings = {};
const diagnosticEntries = new Map();
const executedCommands = [];
const editorCommands = {};
const registeredCommands = {};
const appliedEdits = [];
const shownWarnings = [];
let inputName;
let onDidOpenDocument;
let onDidChangeExtensions;
let onDidChangeDocument;
let onWillRenameFiles;
const saveAllCalls = [];
let onDidRenameFiles;
let informationAnswer;
const shownInformation = [];
const updatedSettings = [];
const disposable = { dispose() {} };
const vscode = {
  Position,
  Selection: class {
    constructor(anchor, active) {
      this.anchor = anchor;
      this.active = active;
      const reversed = active.line < anchor.line || (active.line === anchor.line && active.character < anchor.character);
      this.start = reversed ? active : anchor;
      this.end = reversed ? anchor : active;
    }
  },
  Range,
  Uri: { file: uri },
  ConfigurationTarget: { Global: 1 },
  Location,
  Hover,
  DocumentSymbol,
  SymbolKind: { Function: 11, Method: 5, Variable: 12, Namespace: 2, Module: 1, File: 0 },
  Diagnostic,
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
  CompletionItemTag: { Deprecated: 1 },
  CompletionItemKind: { Method: 1, Function: 2, Variable: 5, Class: 6, Module: 8, Property: 9, Keyword: 13, Snippet: 14, File: 16, Folder: 18, Constant: 20 },
  FoldingRangeKind: { Comment: 1 },
  CodeActionKind: { QuickFix: 'quickfix', RefactorExtract: 'refactor.extract', RefactorRewrite: 'refactor.rewrite' },
  CodeAction: class {
    constructor(title, kind) {
      this.title = title;
      this.kind = kind;
    }
  },
  SelectionRange: class {
    constructor(range, parent) {
      this.range = range;
      this.parent = parent;
    }
  },
  FoldingRange: class {
    constructor(start, end, kind) {
      this.start = start;
      this.end = end;
      this.kind = kind;
    }
  },
  DocumentHighlight: class {
    constructor(range) {
      this.range = range;
    }
  },
  SemanticTokensLegend: class {
    constructor(tokenTypes, tokenModifiers) {
      this.tokenTypes = tokenTypes;
      this.tokenModifiers = tokenModifiers;
    }
  },
  SemanticTokensBuilder: class {
    constructor() {
      this.tokens = [];
    }
    push(range, type, modifiers) {
      this.tokens.push({ range, type, modifiers });
    }
    build() {
      return this.tokens;
    }
  },
  DocumentLink: class {
    constructor(range, target) {
      this.range = range;
      this.target = target;
    }
  },
  SymbolInformation: class {
    constructor(name, kind, containerName, location) {
      this.name = name;
      this.kind = kind;
      this.containerName = containerName;
      this.location = location;
    }
  },
  TextEdit: {
    replace: (range, newText) => ({ range, newText })
  },
  WorkspaceEdit: class {
    constructor() {
      this._edits = new Map();
    }
    replace(targetUri, range, newText) {
      const key = targetUri.fsPath;
      if (!this._edits.has(key)) this._edits.set(key, []);
      this._edits.get(key).push({ range, newText });
    }
    insert(targetUri, position, newText) {
      this.replace(targetUri, new Range(position, position), newText);
    }
    has(targetUri) {
      return this._edits.has(targetUri.fsPath);
    }
    get(targetUri) {
      return this._edits.get(targetUri.fsPath) || [];
    }
    entries() {
      return [...this._edits.entries()].map(([fsPath, edits]) => [uri(fsPath), edits]);
    }
  },
  SignatureHelp: class {
    constructor() {
      this.signatures = [];
      this.activeSignature = 0;
      this.activeParameter = 0;
    }
  },
  SignatureInformation: class {
    constructor(label, documentation) {
      this.label = label;
      this.documentation = documentation;
      this.parameters = [];
    }
  },
  ParameterInformation: class {
    constructor(label, documentation) {
      this.label = label;
      this.documentation = documentation;
    }
  },
  CompletionItem: class {
    constructor(label, kind) {
      this.label = label;
      this.kind = kind;
    }
  },
  CompletionList: class {
    constructor(items, isIncomplete) {
      this.items = items;
      this.isIncomplete = isIncomplete;
    }
  },
  SnippetString: class {
    constructor(value) {
      this.value = value;
    }
  },
  MarkdownString: class {
    constructor(value) {
      this.value = value;
    }
  },
  extensions: {
    getExtension: () => undefined,
    onDidChange: (listener) => {
      onDidChangeExtensions = listener;
      return disposable;
    }
  },
  commands: {
    executeCommand: async (...args) => executedCommands.push(args),
    registerCommand: (name, handler) => {
      registeredCommands[name] = handler;
      return disposable;
    },
    registerTextEditorCommand: (name, handler) => {
      editorCommands[name] = handler;
      return disposable;
    }
  },
  window: {
    activeTextEditor: undefined,
    showInputBox: async () => inputName,
    showWarningMessage: (message) => shownWarnings.push(message),
    showInformationMessage: async (message, ...items) => {
      shownInformation.push({ message, items });
      return informationAnswer;
    }
  },
  workspace: {
    workspaceFolders: [{ uri: uri('/virtual/work') }],
    textDocuments: [],
    findFiles: async () => [...files.keys()].map(uri),
    fs: {
      readFile: async (targetUri) => Buffer.from(files.get(targetUri.fsPath))
    },
    getConfiguration: () => ({
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
      update: async (key, value, target) => updatedSettings.push({ key, value, target })
    }),
    onDidChangeConfiguration: () => disposable,
    applyEdit: async (edit) => appliedEdits.push(edit),
    saveAll: async (includeUntitled) => {
      saveAllCalls.push(includeUntitled);
      return true;
    },
    openTextDocument: async (targetUri) => new Document(targetUri, files.get(targetUri.fsPath)),
    onDidChangeTextDocument: (listener) => {
      onDidChangeDocument = listener;
      return disposable;
    },
    onDidOpenTextDocument: (listener) => {
      onDidOpenDocument = listener;
      return disposable;
    },
    onDidCloseTextDocument: () => disposable,
    onWillRenameFiles: (listener) => {
      onWillRenameFiles = listener;
      return disposable;
    },
    onDidCreateFiles: () => disposable,
    onDidDeleteFiles: () => disposable,
    onDidRenameFiles: (listener) => {
      onDidRenameFiles = listener;
      return disposable;
    },
    createFileSystemWatcher: () => ({
      onDidCreate() {},
      onDidChange() {},
      onDidDelete() {},
      dispose() {}
    })
  },
  languages: {
    createDiagnosticCollection: () => ({
      set: (targetUri, entries) => diagnosticEntries.set(targetUri.fsPath, entries),
      delete: (targetUri) => diagnosticEntries.delete(targetUri.fsPath),
      dispose() {}
    }),
    registerDefinitionProvider: (_selector, provider) => {
      providers.definition = provider;
      return disposable;
    },
    registerDocumentSymbolProvider: (_selector, provider) => {
      providers.documentSymbols = provider;
      return disposable;
    },
    registerHoverProvider: (_selector, provider) => {
      providers.hover = provider;
      return disposable;
    },
    registerReferenceProvider: (_selector, provider) => {
      providers.references = provider;
      return disposable;
    },
    registerRenameProvider: (_selector, provider) => {
      providers.rename = provider;
      return disposable;
    },
    registerDocumentSemanticTokensProvider: (_selector, provider, legend) => {
      providers.semanticTokens = provider;
      providers.semanticTokensLegend = legend;
      return disposable;
    },
    registerSignatureHelpProvider: (_selector, provider, ...triggerCharacters) => {
      providers.signatureHelp = provider;
      providers.signatureHelpTriggerCharacters = triggerCharacters;
      return disposable;
    },
    registerCompletionItemProvider: (_selector, provider, ...triggerCharacters) => {
      providers.completion = provider;
      providers.completionTriggerCharacters = triggerCharacters;
      return disposable;
    },
    registerDocumentLinkProvider: (_selector, provider) => {
      providers.documentLinks = provider;
      return disposable;
    },
    registerWorkspaceSymbolProvider: (provider) => {
      providers.workspaceSymbols = provider;
      return disposable;
    },
    registerSelectionRangeProvider: (_selector, provider) => {
      providers.selection = provider;
      return disposable;
    },
    registerFoldingRangeProvider: (_selector, provider) => {
      providers.folding = provider;
      return disposable;
    },
    registerCodeActionsProvider: (_selector, provider) => {
      providers.codeActions = provider;
      return disposable;
    },
    registerDocumentHighlightProvider: (_selector, provider) => {
      providers.highlights = provider;
      return disposable;
    },
    registerDocumentFormattingEditProvider: (_selector, provider) => {
      providers.formatting = provider;
      return disposable;
    },
    registerDocumentRangeFormattingEditProvider: (_selector, provider) => {
      providers.rangeFormatting = provider;
      return disposable;
    },
  }
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, parent, isMain);
};
const extension = require('../extension');
Module._load = originalLoad;

function positionAt(text, targetOffset) {
  return new Document(uri('/virtual/work/pages/main.ftl'), text).positionAt(targetOffset);
}

async function run() {
  const initialFiles = new Map(files);
  const subscriptions = [];
  extension.activate({ subscriptions });
  const mainUri = uri('/virtual/work/pages/main.ftl');

  const applyTypedCharacter = async (
    text,
    character,
    insertionOffset = text.length - character.length,
    expectedSelectionOffset = insertionOffset + character.length
  ) => {
    const document = new Document(mainUri, text);
    const editor = {
      document,
      edit: async (callback) => {
        let insertion;
        callback({
          insert: (position, value) => { insertion = { start: position, end: position, value }; },
          delete: (range) => { insertion = { start: range.start, end: range.end, value: '' }; }
        });
        if (!insertion) return false;
        const start = document.offsetAt(insertion.start);
        const end = document.offsetAt(insertion.end);
        document.text = `${document.text.slice(0, start)}${insertion.value}${document.text.slice(end)}`;
        return true;
      }
    };
    vscode.window.activeTextEditor = editor;
    await onDidChangeDocument({
      document,
      contentChanges: [{ rangeOffset: insertionOffset, rangeLength: 0, text: character }]
    });
    if (editor.selection) {
      assert.strictEqual(document.offsetAt(editor.selection.active), expectedSelectionOffset);
    }
    vscode.window.activeTextEditor = undefined;
    return document.getText();
  };

  assert.strictEqual(await applyTypedCharacter('<section>', '>'), '<section></section>');
  assert.strictEqual(await applyTypedCharacter('<#macro render>', '>'), '<#macro render></#macro>');
  assert.strictEqual(await applyTypedCharacter('<@render>', '>'), '<@render></@render>');
  // Only directives that need an end tag are closed.
  assert.strictEqual(await applyTypedCharacter('<#noescape>', '>'), '<#noescape></#noescape>');
  assert.strictEqual(await applyTypedCharacter('<#assign x>', '>'), '<#assign x></#assign>');
  assert.strictEqual(await applyTypedCharacter('<#local x in ns>', '>'), '<#local x in ns></#local>');
  for (const unclosed of [
    '<#assign x = 1>', '<#assign x += 1>', '<#global x++>', '<#local a = 1 b = 2>', '<#sep>',
    '<#recover>', '<#else>', '<#include "a.ftl">', '<#import "a.ftl" as a>', '<#break>', '<#unknown>'
  ]) {
    assert.strictEqual(await applyTypedCharacter(unclosed, '>'), unclosed, unclosed);
  }

  // No closing tags inside of strings
  for (const inString of ['<#assign x = "<#if a>', '<@m t="a ${b} <#list c>', '<#if a><#assign x = "</']) {
    assert.strictEqual(await applyTypedCharacter(inString, inString.slice(-1)), inString, inString);
  }
  // HTML in strings is closed
  assert.strictEqual(await applyTypedCharacter('<#assign x = \'<div>', '>'), '<#assign x = \'<div></div>');
  assert.strictEqual(await applyTypedCharacter('${"<b>', '>'), '${"<b></b>');
  assert.strictEqual(await applyTypedCharacter('<#assign x = "<img>', '>'), '<#assign x = "<img>');
  assert.strictEqual(await applyTypedCharacter('<@m t="<a href=\\"x\\">', '>'), '<@m t="<a href=\\"x\\"></a>');
  assert.strictEqual(
    await applyTypedCharacter('<#assign x = "<p>a</', '/', undefined, '<#assign x = "<p>a</p>'.length),
    '<#assign x = "<p>a</p>'
  );
  assert.strictEqual(await applyTypedCharacter('<div><#assign x = "a</', '/'), '<div><#assign x = "a</');
  assert.strictEqual(await applyTypedCharacter('<#assign x = "<#if a>', '>'), '<#assign x = "<#if a>');
  assert.strictEqual(await applyTypedCharacter('<#assign x = "<a>"><#if b>', '>'), '<#assign x = "<a>"><#if b></#if>');
  assert.strictEqual(await applyTypedCharacter('<#assign x = "a"><#if b>', '>'), '<#assign x = "a"><#if b></#if>');
  assert.strictEqual(await applyTypedCharacter('<@m t="${f(1)}"><#if b>', '>'), '<@m t="${f(1)}"><#if b></#if>');
  assert.strictEqual(await applyTypedCharacter('<#assign x = "${y?then(\'<p>\', \'\')}"><#if b>', '>'), '<#assign x = "${y?then(\'<p>\', \'\')}"><#if b></#if>');
  assert.strictEqual(await applyTypedCharacter('<#function total>', '>'), '<#function total></#function>');
  assert.strictEqual(await applyTypedCharacter('<img>', '>'), '<img>');
  assert.strictEqual(await applyTypedCharacter('<section></section>', '>', '<section'.length), '<section></section>');
  assert.strictEqual(await applyTypedCharacter('<div title="a>b">', '>'), '<div title="a>b"></div>');
  assert.strictEqual(await applyTypedCharacter('<#if items[0] > 1>', '>'), '<#if items[0] > 1></#if>');
  assert.strictEqual(
    await applyTypedCharacter('<div><span>text</', '/', undefined, '<div><span>text</span>'.length),
    '<div><span>text</span>'
  );
  assert.strictEqual(
    await applyTypedCharacter('<#if ready><div>text</', '/', undefined, '<#if ready><div>text</div>'.length),
    '<#if ready><div>text</div>'
  );
  assert.strictEqual(
    await applyTypedCharacter('<div><#if ready>text</', '/', undefined, '<div><#if ready>text</#if>'.length),
    '<div><#if ready>text</#if>'
  );
  assert.strictEqual(
    await applyTypedCharacter('<@cards.render>text</', '/', undefined, '<@cards.render>text</@cards.render>'.length),
    '<@cards.render>text</@cards.render>'
  );
  assert.strictEqual(
    await applyTypedCharacter('<#if ready><#list items as item>text</', '/', undefined, '<#if ready><#list items as item>text</#list>'.length),
    '<#if ready><#list items as item>text</#list>'
  );
  // A slash that makes a start tag self-closing removes its end tag.
  const typeSlash = (text) => applyTypedCharacter(text.replace('|', '/'), '/', text.indexOf('|'));
  assert.strictEqual(await typeSlash('<@render|></@render>'), '<@render/>');
  assert.strictEqual(await typeSlash('<div><@cards.render title="a" |>text</@cards.render></div>'), '<div><@cards.render title="a" />text</div>');
  assert.strictEqual(await typeSlash('<@outer><@inner|><@inner></@inner></@inner></@outer>'), '<@outer><@inner/><@inner></@inner></@outer>');
  assert.strictEqual(await typeSlash('<div class="a"|>\n  text\n</div >'), '<div class="a"/>\n  text\n');
  assert.strictEqual(await typeSlash('<section><div|></div></section>'), '<section><div/></section>');
  assert.strictEqual(await typeSlash('<@render x="a|"></@render>'), '<@render x="a/"></@render>');
  assert.strictEqual(await typeSlash('<@render|>'), '<@render/>');
  assert.strictEqual(await applyTypedCharacter('<@render/></@render>', '>', '<@render/'.length), '<@render/>');
  assert.strictEqual(await applyTypedCharacter('<span>a <span/> b</span>', '>', '<span>a <span/'.length), '<span>a <span/> b</span>');
  // A slash typed at the end of a start tag ends the tag.
  const endTag = (text, expected) => applyTypedCharacter(
    text.replace('|', '/'), '/', text.indexOf('|'), expected.indexOf('|')
  ).then((result) => assert.strictEqual(result, expected.replace('|', ''), text));
  await endTag('<#include "a.ftl" |', '<#include "a.ftl" />|');
  await endTag('<@render|', '<@render/>|');
  await endTag('<@cards.render title="a" |\ntext', '<@cards.render title="a" />|\ntext');
  await endTag('<#else|', '<#else/>|');
  await endTag('<br|', '<br/>|');
  await endTag('<input disabled |', '<input disabled />|');
  await endTag('<img src="a.png"|', '<img src="a.png"/>|');
  await endTag('<#assign x = "<br|', '<#assign x = "<br/>|');
  for (const unchanged of [
    '<|', '<#assign x = a |', '<#assign x = a|', '<@m x=a |', '<#if (a |', '<#include "a|',
    '<a href=|', '<a href=x|', '<div| class="a">', '<div>|', 'a |', '<#assign x = "a |',
    '<#if a < b |'
  ]) {
    await endTag(unchanged, unchanged.replace('|', '/|'));
  }
  settings.tagSyntax = 'squareBracket';
  await endTag('[#include "a.ftl" |', '[#include "a.ftl" /]|');
  await endTag('<br|', '<br/>|');
  assert.strictEqual(await typeSlash('[#if ready]text[@render|][/@render][/#if]'), '[#if ready]text[@render/][/#if]');
  assert.strictEqual(await applyTypedCharacter('[#function total]', ']'), '[#function total][/#function]');
  assert.strictEqual(await applyTypedCharacter('[#if items[0]]', ']'), '[#if items[0]][/#if]');
  assert.strictEqual(
    await applyTypedCharacter('[#if ready]text[/', '/', undefined, '[#if ready]text[/#if]'.length),
    '[#if ready]text[/#if]'
  );
  delete settings.tagSyntax;

  const toggleComments = (text, selections, uriToUse = mainUri) => {
    const commentDocument = new Document(uriToUse, text);
    const lines = text.split('\n');
    editorCommands['freemarker.toggleLineComment'](
      {
        document: commentDocument,
        selections: selections.map(([startLine, startCharacter, endLine, endCharacter]) =>
          new Range(startLine, startCharacter, endLine, endCharacter))
      },
      { replace: (range, value) => {
        assert.strictEqual(range.end.character, lines[range.start.line].length);
        lines[range.start.line] = value;
      } }
    );
    return lines.join('\n');
  };
  assert.strictEqual(
    toggleComments('<div>\n  <p>a</p>\n  <p>b</p>\n</div>', [[1, 4, 2, 3]]),
    '<div>\n<#--   <p>a</p> -->\n<#--   <p>b</p> -->\n</div>'
  );
  assert.strictEqual(
    toggleComments('<div>\n<#--   <p>a</p> -->\n<#--   <p>b</p> -->\n</div>', [[1, 0, 3, 0]]),
    '<div>\n  <p>a</p>\n  <p>b</p>\n</div>'
  );
  assert.strictEqual(toggleComments('a\nb\nc', [[0, 0, 0, 0], [2, 1, 2, 1]]), '<#-- a -->\nb\n<#-- c -->');
  assert.strictEqual(toggleComments('a\nb', [[0, 0, 1, 0], [0, 1, 1, 1]]), '<#-- a -->\n<#-- b -->');
  assert.strictEqual(toggleComments('[#if a]\ntext\n[/#if]', [[1, 0, 1, 0]]), '[#if a]\n[#-- text --]\n[/#if]');

  // Toggle Block Comment uses the comment of the tag syntax and keeps the commented text selected.
  const toggleBlock = async (text, selections) => {
    const blockDocument = new Document(mainUri, text);
    const editor = {
      document: blockDocument,
      selections: selections.map(([start, end]) => new vscode.Selection(blockDocument.positionAt(start), blockDocument.positionAt(end))),
      edit: async (callback) => {
        const replacements = [];
        callback({ replace: (range, value) => replacements.push([blockDocument.offsetAt(range.start), blockDocument.offsetAt(range.end), value]) });
        for (const [start, end, value] of replacements.reverse()) {
          blockDocument.text = blockDocument.text.slice(0, start) + value + blockDocument.text.slice(end);
        }
        return true;
      }
    };
    vscode.window.activeTextEditor = editor;
    await registeredCommands['freemarker.toggleBlockComment']();
    vscode.window.activeTextEditor = undefined;
    return [blockDocument.text, editor.selections.map((selection) =>
      [blockDocument.offsetAt(selection.anchor), blockDocument.offsetAt(selection.active)])];
  };
  assert.deepStrictEqual(await toggleBlock('[#if a]x[/#if] y', [[7, 8], [15, 16]]), [
    '[#if a][#-- x --][/#if] [#-- y --]', [[12, 13], [29, 30]]
  ]);
  assert.deepStrictEqual(await toggleBlock('[#if a][#-- x --][/#if] [#-- y --]', [[12, 13], [29, 30]]), [
    '[#if a]x[/#if] y', [[7, 8], [15, 16]]
  ]);
  assert.deepStrictEqual(await toggleBlock('<p></p>', [[3, 3]]), ['<p><#--  --></p>', [[8, 8]]]);

  const mainText = files.get(mainUri.fsPath);
  const document = new Document(mainUri, mainText);

  const outlineSymbols = await providers.documentSymbols.provideDocumentSymbols(document);
  assert(outlineSymbols.every((symbol) => symbol.children.length === 0));
  assert.deepStrictEqual(outlineSymbols.slice(0, 6).map((symbol) => [symbol.name, symbol.detail]), [
    ['cards', 'import ../lib/cards.ftl'],
    ['toolkit', 'import ../lib/toolkit.ftl'],
    ['_privateCards', 'import ../lib/cards.ftl'],
    ['shared.ftl', 'include shared.ftl'],
    ['pageTitle', 'variable'],
    ['greeting', 'variable']
  ]);
  const cardsImportOffset = mainText.indexOf('as cards') + 'as '.length;
  assert.deepStrictEqual(
    outlineSymbols.find((symbol) => symbol.name === 'cards').selectionRange.start,
    positionAt(mainText, cardsImportOffset)
  );
  assert(outlineSymbols.some((symbol) => symbol.name === 'settings'));
  assert(!outlineSymbols.some((symbol) => ['fontSize', 'product', 'hiddenNamespace'].includes(symbol.name)));
  const cardsOutline = await providers.documentSymbols.provideDocumentSymbols(
    new Document(uri('/virtual/work/lib/cards.ftl'), files.get('/virtual/work/lib/cards.ftl'))
  );
  assert.deepStrictEqual(cardsOutline.map((symbol) => symbol.name), [
    'nested', 'render', '_hidden', '_hiddenFunction', '_helper', 'publicHelper', 'total', 'salutation', 'theme', '_internal'
  ]);
  assert.strictEqual(cardsOutline.find((symbol) => symbol.name === 'render').kind, vscode.SymbolKind.Method);
  assert.strictEqual(cardsOutline.find((symbol) => symbol.name === 'total').kind, vscode.SymbolKind.Function);
  assert.strictEqual(cardsOutline.find((symbol) => symbol.name === 'nested').kind, vscode.SymbolKind.Module);

  const invalidDocument = new Document(mainUri, '<#if ready>\n</#list>');
  onDidOpenDocument(invalidDocument);
  assert.strictEqual(diagnosticEntries.get(mainUri.fsPath).length, 2);
  assert(diagnosticEntries.get(mainUri.fsPath)[0].message.includes('does not match the open'));

  invalidDocument.text = '<#if ready>\n</#if>';
  onDidChangeDocument({ document: invalidDocument });
  assert.strictEqual(diagnosticEntries.has(mainUri.fsPath), false);

  invalidDocument.text = '<section>\n<p>Ready</p>';
  onDidChangeDocument({ document: invalidDocument });
  assert.deepStrictEqual(
    diagnosticEntries.get(mainUri.fsPath).map((entry) => [entry.message, entry.severity, entry.range.end.character]),
    [['Unclosed HTML tag <section>.', vscode.DiagnosticSeverity.Warning, '<section'.length]]
  );
  settings.validateHtmlTags = false;
  onDidChangeDocument({ document: invalidDocument });
  assert.strictEqual(diagnosticEntries.has(mainUri.fsPath), false);
  delete settings.validateHtmlTags;

  const unformatted = new Document(mainUri, '<#if ready>\n<p>Ready</p>\n</#if>');
  const formatEdits = providers.formatting.provideDocumentFormattingEdits(unformatted, {
    insertSpaces: true,
    tabSize: 2
  });
  assert.strictEqual(formatEdits.length, 1);
  assert.strictEqual(formatEdits[0].newText, '<#if ready>\n  <p>Ready</p>\n</#if>');
  // Pasted lines are indented to fit; the lines around them and their line breaks stay
  const pasted = new Document(mainUri, '<#if ready>\n<div>\n<p>Ready</p></div>\n</#if>\n<p>x</p>');
  const rangeEdits = providers.rangeFormatting.provideDocumentRangeFormattingEdits(
    pasted, new Range(new Position(1, 0), new Position(3, 0)), { insertSpaces: true, tabSize: 2 }
  );
  assert.deepStrictEqual(rangeEdits.map((edit) => [edit.range.start.line, edit.newText]), [[1, '  <div>'], [2, '    <p>Ready</p></div>']]);
  // Lines pasted after the indentation of a line push its text to the next line, which is
  // indented again
  const pastedBefore = new Document(mainUri, '<#list xs as x>\n  <#if ready>\n    <p>x</p>\n      <p>y</p>\n</#if>\n</#list>');
  const beforeEdits = providers.rangeFormatting.provideDocumentRangeFormattingEdits(
    pastedBefore, new Range(new Position(3, 2), new Position(4, 0)), { insertSpaces: true, tabSize: 2 }
  );
  assert.deepStrictEqual(beforeEdits.map((edit) => [edit.range.start.line, edit.newText]), [[3, '    <p>y</p>'], [4, '  </#if>']]);

  const memberOffset = mainText.indexOf('cards.render') + 'cards.'.length;
  const memberDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, memberOffset));
  assert.strictEqual(memberDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  assert.strictEqual(memberDefinition.range.start.character, '<#macro '.length);

  const namespaceOffset = mainText.indexOf('cards.render') + 1;
  const namespaceDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, namespaceOffset)
  );
  assert.strictEqual(namespaceDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  assert.strictEqual(namespaceDefinition.range.line, 0);

  const namespaceHover = await providers.hover.provideHover(
    document,
    positionAt(mainText, mainText.indexOf('cards.render') + 1)
  );
  assert(namespaceHover.contents[0].value.includes('Namespace `cards`'));
  assert(namespaceHover.contents[0].value.includes('Template: `cards.ftl`'));

  const macroHover = await providers.hover.provideHover(
    document,
    positionAt(mainText, mainText.indexOf('cards.render') + 'cards.'.length + 1)
  );
  assert(macroHover.contents[0].value.includes('macro render'));
  assert(macroHover.contents[0].value.includes('Renders a card with configurable styling.'));
  assert(macroHover.contents[0].value.includes('className'));

  const variableHover = await providers.hover.provideHover(
    document,
    positionAt(mainText, mainText.indexOf('cards.theme') + 'cards.'.length + 1)
  );
  assert(variableHover.contents[0].value.includes('variable theme'));
  assert(variableHover.contents[0].value.includes('The selected theme color.'));
  assert(variableHover.contents[0].value.includes('Value: `"blue"`'));

  const captureVariableHover = await providers.hover.provideHover(
    document,
    positionAt(mainText, mainText.indexOf('cards.salutation') + 'cards.'.length + 1)
  );
  assert(captureVariableHover.contents[0].value.includes('Greeting shown to the visitor.'));

  const functionHover = await providers.hover.provideHover(
    document,
    positionAt(mainText, mainText.indexOf('cards.total') + 'cards.'.length + 1)
  );
  assert(functionHover.contents[0].value.includes('function total'));
  assert(functionHover.contents[0].value.includes('Calculates a total from the supplied values.'));
  assert(functionHover.contents[0].value.includes('precision'));

  const closingNamespaceOffset = mainText.indexOf('</@cards.render>') + '</@cards.'.length + 1;
  const closingNamespaceDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, closingNamespaceOffset)
  );
  assert.strictEqual(closingNamespaceDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');

  const includeOffset = mainText.indexOf('shared.ftl') + 1;
  const includeDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, includeOffset));
  assert.strictEqual(includeDefinition.uri.fsPath, '/virtual/work/pages/shared.ftl');

  const localOffset = mainText.indexOf('layout />') + 1;
  const localDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, localOffset));
  assert.strictEqual(localDefinition.uri.fsPath, '/virtual/work/pages/shared.ftl');

  const closingMacroOffset = mainText.indexOf('</@layout>') + '</@'.length + 1;
  const closingMacroDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, closingMacroOffset));
  assert.strictEqual(closingMacroDefinition.uri.fsPath, '/virtual/work/pages/shared.ftl');

  const variableOffset = mainText.indexOf('pageTitle}', 1) + 1;
  const variableDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, variableOffset));
  assert.strictEqual(variableDefinition.uri.fsPath, mainUri.fsPath);
  assert.strictEqual(variableDefinition.range.start.character, '<#assign '.length);

  const greetingOffset = mainText.indexOf('greeting}', 1) + 1;
  const greetingDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, greetingOffset)
  );
  assert.strictEqual(greetingDefinition.uri.fsPath, mainUri.fsPath);

  const loopVariableOffset = mainText.indexOf('product}</') + 1;
  const loopVariableDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, loopVariableOffset));
  assert.strictEqual(loopVariableDefinition.uri.fsPath, mainUri.fsPath);
  assert.strictEqual(
    loopVariableDefinition.range.start.line,
    positionAt(mainText, mainText.indexOf('<#list products')).line
  );

  const nestedHashOffset = mainText.indexOf('settings.editor.fontSize') + 'settings.editor.'.length;
  const nestedHashDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, nestedHashOffset)
  );
  assert.strictEqual(nestedHashDefinition.uri.fsPath, mainUri.fsPath);
  assert.deepStrictEqual(
    nestedHashDefinition.range.start,
    positionAt(mainText, mainText.indexOf('fontSize'))
  );
  const nestedHashCompletions = await providers.completion.provideCompletionItems(
    document,
    positionAt(mainText, mainText.indexOf('settings.editor.fontSize') + 'settings.editor.'.length)
  );
  assert(nestedHashCompletions.some((item) => item.label === 'fontSize = 14'));
  const nestedHashReferences = await providers.references.provideReferences(
    document,
    nestedHashDefinition.range.start,
    { includeDeclaration: false }
  );
  assert.strictEqual(nestedHashReferences.length, 2);

  const namespaceVariableOffset = mainText.indexOf('cards.theme') + 'cards.'.length;
  const namespaceVariableDefinition = await providers.definition.provideDefinition(document, positionAt(mainText, namespaceVariableOffset));
  assert.strictEqual(namespaceVariableDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  assert.strictEqual(
    namespaceVariableDefinition.range.start.line,
    positionAt(files.get('/virtual/work/lib/cards.ftl'), files.get('/virtual/work/lib/cards.ftl').indexOf('theme =')).line
  );

  const captureVariableOffset = mainText.indexOf('cards.salutation') + 'cards.'.length;
  const captureVariableDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, captureVariableOffset)
  );
  assert.strictEqual(captureVariableDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  assert.strictEqual(
    captureVariableDefinition.range.start.character,
    '<#assign '.length
  );

  const completionOffset = mainText.indexOf('<@cards.render') + '<@cards.'.length;
  const completions = await providers.completion.provideCompletionItems(document, positionAt(mainText, completionOffset));
  assert.deepStrictEqual(completions.map((item) => item.label), [
    'nested',
    'salutation = Hello World',
    'theme = "blue"',
    'total(items, precision=2, label="compact")',
    'publicHelper()',
    'render(title, className="button")'
  ]);
  assert(!completions.some((item) => item.label === 'macroOnly' || item.label === 'functionOnly'));
  assert.deepStrictEqual(
    [...completions].sort((left, right) => left.sortText.localeCompare(right.sortText)).map((item) => item.label),
    ['nested', 'salutation = Hello World', 'theme = "blue"', 'total(items, precision=2, label="compact")', 'publicHelper()', 'render(title, className="button")']
  );
  assert(!completions.some((item) => item.label.startsWith('_')));
  assert.strictEqual(completions.find((item) => item.label === 'nested').kind, vscode.CompletionItemKind.Module);
  assert.strictEqual(completions.find((item) => item.insertText === 'theme').kind, vscode.CompletionItemKind.Variable);
  assert.strictEqual(completions.find((item) => item.insertText === 'salutation').kind, vscode.CompletionItemKind.Variable);
  assert.strictEqual(completions.find((item) => item.insertText === 'salutation').detail, 'cards.ftl');
  assert.strictEqual(
    completions.find((item) => item.insertText === 'salutation').documentation.value,
    'variable salutation\n\nDefinition\n\n```ftl\n<#assign salutation>\n  Hello World\n</#assign>\n```'
  );
  assert.strictEqual(completions.find((item) => item.insertText === 'total').kind, vscode.CompletionItemKind.Function);
  assert.strictEqual(
    completions.find((item) => item.insertText === 'total').detail,
    'cards.ftl'
  );
  assert.strictEqual(
    completions.find((item) => item.insertText === 'total').documentation.value,
    'function total\n\nCalculates a total from the supplied values.\n\nParameter:\n\n- `items` (Required)\n- `precision` = `2`\n- `label` = `"compact"`'
  );
  assert.strictEqual(
    completions.find((item) => item.insertText === 'render').documentation.value,
    'macro render\n\nRenders a card with configurable styling.\n\nParameter:\n\n- `title` (Required)\n- `className` = `"button"`'
  );
  assert.strictEqual(
    completions.find((item) => item.insertText === 'theme').documentation.value,
    'variable theme\n\nDefinition\n\n```ftl\n<#assign theme = "blue">\n```'
  );
  assert.strictEqual(completions.find((item) => item.insertText === 'theme').detail, 'cards.ftl');
  assert.strictEqual(completions.find((item) => item.insertText === 'render').kind, vscode.CompletionItemKind.Method);

  const expressionCompletionDocument = new Document(mainUri, `${mainText}\n\${cards.`);
  const expressionCompletions = await providers.completion.provideCompletionItems(
    expressionCompletionDocument,
    expressionCompletionDocument.positionAt(expressionCompletionDocument.getText().length)
  );
  assert(expressionCompletions.some((item) => item.insertText === 'total'));
  assert.strictEqual(expressionCompletions.find((item) => item.insertText === 'total').kind, vscode.CompletionItemKind.Function);
  assert(expressionCompletions.some((item) => item.insertText === 'theme'));
  assert(expressionCompletions.some((item) => item.insertText === 'nested'));
  assert(!expressionCompletions.some((item) =>
    ['macroOnly', 'functionOnly', 'hiddenNamespace'].includes(item.label.split(/[ (]/)[0])
  ));
  const macroCompletionDocument = new Document(mainUri, `${mainText}\n<@cards.`);
  const macroCompletions = await providers.completion.provideCompletionItems(
    macroCompletionDocument,
    macroCompletionDocument.positionAt(macroCompletionDocument.getText().length)
  );
  assert(macroCompletions.some((item) => item.label === 'render(title, className="button")'));
  assert(!macroCompletions.some((item) =>
    ['macroOnly', 'functionOnly', 'hiddenNamespace'].includes(item.label.split(/[ (]/)[0])
  ));
  assert(!expressionCompletions.some((item) => item.kind === vscode.CompletionItemKind.Method));
  assert(!expressionCompletions.some((item) => item.kind === vscode.CompletionItemKind.Snippet));

  const interpolationRootDocument = new Document(mainUri, `${mainText}\n\${pa`);
  const interpolationRootCompletions = await providers.completion.provideCompletionItems(
    interpolationRootDocument,
    interpolationRootDocument.positionAt(interpolationRootDocument.getText().length)
  );
  assert(interpolationRootCompletions.some((item) => item.insertText === 'pageTitle'));
  assert(interpolationRootCompletions.some((item) => item.insertText === 'cards'));
  assert(!interpolationRootCompletions.some((item) => item.kind === vscode.CompletionItemKind.Method));
  assert(!interpolationRootCompletions.some((item) => item.kind === vscode.CompletionItemKind.Snippet));

  const nestedExpressionCompletionDocument = new Document(mainUri, `${mainText}\n\${toolkit.nested.`);
  const nestedExpressionCompletions = await providers.completion.provideCompletionItems(
    nestedExpressionCompletionDocument,
    nestedExpressionCompletionDocument.positionAt(nestedExpressionCompletionDocument.getText().length)
  );
  assert(nestedExpressionCompletions.some((item) => item.insertText === 'funcTest'));
  assert.strictEqual(
    nestedExpressionCompletions.find((item) => item.insertText === 'funcTest').kind,
    vscode.CompletionItemKind.Function
  );

  const functionArgumentDocument = new Document(mainUri, `${mainText}\n\${toolkit.nested.funcTest(`);
  const functionArgumentCompletions = await providers.completion.provideCompletionItems(
    functionArgumentDocument,
    functionArgumentDocument.positionAt(functionArgumentDocument.getText().length)
  );
  assert(functionArgumentCompletions.some((item) => item.insertText === 'pageTitle'));
  assert(functionArgumentCompletions.some((item) => item.insertText === 'cards'));
  assert(!functionArgumentCompletions.some((item) => item.kind === vscode.CompletionItemKind.Snippet));
  assert.strictEqual(
    functionArgumentCompletions[0].documentation.value,
    'Arguments for funcTest\n\n- **`wert` (Required)**\n- `fallback` = `"standard"`'
  );
  assert(functionArgumentCompletions.some((item) => item.label === 'pageTitle = "Home"'));
  assert(functionArgumentCompletions.some((item) => item.label === 'cards'));
  assert.strictEqual(functionArgumentCompletions[0].detail, 'main.ftl');
  const secondFunctionArgumentDocument = new Document(
    mainUri,
    `${mainText}\n\${toolkit.nested.funcTest(pageTitle, `
  );
  const secondFunctionArgumentCompletions = await providers.completion.provideCompletionItems(
    secondFunctionArgumentDocument,
    secondFunctionArgumentDocument.positionAt(secondFunctionArgumentDocument.getText().length)
  );
  assert.strictEqual(
    secondFunctionArgumentCompletions[0].documentation.value,
    'Arguments for funcTest\n\n- `wert` = `pageTitle`\n- **`fallback` = `"standard"`**'
  );

  const namespaceArgumentDocument = new Document(mainUri, `${mainText}\n\${toolkit.nested.funcTest(1, cards.`);
  const namespaceArgumentCompletions = await providers.completion.provideCompletionItems(
    namespaceArgumentDocument,
    namespaceArgumentDocument.positionAt(namespaceArgumentDocument.getText().length)
  );
  assert(namespaceArgumentCompletions.some((item) => item.insertText === 'theme'));
  assert(!namespaceArgumentCompletions.some((item) => item.insertText === 'pageTitle'));
  const macroValueArgumentDocument = new Document(mainUri, `${mainText}\n<@layout x=toolkit.nested.funcTest(1,cards.`);
  const macroValueArgumentCompletions = await providers.completion.provideCompletionItems(
    macroValueArgumentDocument,
    macroValueArgumentDocument.positionAt(macroValueArgumentDocument.getText().length)
  );
  assert(macroValueArgumentCompletions.some((item) => item.insertText === 'theme'));
  assert(!macroValueArgumentCompletions.some((item) => item.insertText === 'pageTitle'));

  const escapedValueDocument = new Document(mainUri, `${mainText}\n<@layout a="\\\\" x=cards.`);
  const escapedValueCompletions = await providers.completion.provideCompletionItems(
    escapedValueDocument,
    escapedValueDocument.positionAt(escapedValueDocument.getText().length)
  );
  assert(escapedValueCompletions.some((item) => item.insertText === 'theme'));

  const literalFunctionArgumentDocument = new Document(
    mainUri,
    `${mainText}\n\${toolkit.nested.funcTest("wert", `
  );
  const literalFunctionArgumentCompletions = await providers.completion.provideCompletionItems(
    literalFunctionArgumentDocument,
    literalFunctionArgumentDocument.positionAt(literalFunctionArgumentDocument.getText().length)
  );
  assert.strictEqual(
    literalFunctionArgumentCompletions[0].documentation.value,
    'Arguments for funcTest\n\n- `wert` = `"wert"`\n- **`fallback` = `"standard"`**'
  );
  assert(secondFunctionArgumentCompletions.some((item) => item.label === 'pageTitle = "Home"'));

  const macroCallDocument = new Document(mainUri, `${mainText}\n<@cards.render `);
  const macroArgumentCompletions = await providers.completion.provideCompletionItems(
    macroCallDocument,
    macroCallDocument.positionAt(macroCallDocument.getText().length)
  );
  assert.deepStrictEqual(macroArgumentCompletions.map((item) => item.label), ['title (Required)', 'className="button"']);
  assert(!macroArgumentCompletions.some((item) => item.kind === vscode.CompletionItemKind.Snippet));
  assert.strictEqual(macroArgumentCompletions[0].insertText, 'title=');
  assert.strictEqual(macroArgumentCompletions[0].kind, vscode.CompletionItemKind.Property);
  assert.strictEqual(macroArgumentCompletions[1].documentation.value, 'Default: `"button"`');
  const macroValueFunctionDocument = new Document(mainUri, `${mainText}\n<@cards.render title=cards.total(1, `);
  const macroValueFunctionCompletions = await providers.completion.provideCompletionItems(
    macroValueFunctionDocument,
    macroValueFunctionDocument.positionAt(macroValueFunctionDocument.getText().length)
  );
  assert(macroValueFunctionCompletions[0].documentation.value.startsWith('Arguments for total'));
  assert(macroValueFunctionCompletions.some((item) => item.label === 'pageTitle = "Home"'));
  // An interpolation in a string
  for (const tail of ['<@cards.render title="${cards.total(1, ', '<#assign x = "a ${cards.total(1, ']) {
    const stringDocument = new Document(mainUri, `${mainText}\n${tail}`);
    const stringCompletions = await providers.completion.provideCompletionItems(
      stringDocument,
      stringDocument.positionAt(stringDocument.getText().length)
    );
    assert(stringCompletions[0].documentation.value.startsWith('Arguments for total'), tail);
    assert(stringCompletions[0].documentation.value.includes('**`precision` = `2`**'), tail);
  }
  const usedMacroArgumentDocument = new Document(mainUri, `${mainText}\n<@cards.render title="Hello" `);
  const unusedMacroArgumentCompletions = await providers.completion.provideCompletionItems(
    usedMacroArgumentDocument,
    usedMacroArgumentDocument.positionAt(usedMacroArgumentDocument.getText().length)
  );
  assert.deepStrictEqual(unusedMacroArgumentCompletions.map((item) => item.label), ['className="button"']);
  assert.strictEqual(unusedMacroArgumentCompletions[0].insertText, 'className=');

  const laterMacroArgumentDocument = new Document(mainUri, `${mainText}\n<@cards.render title="Later" className="primary">`);
  const beforeLaterArgumentPosition = laterMacroArgumentDocument.positionAt(
    laterMacroArgumentDocument.getText().lastIndexOf('<@cards.render ') + '<@cards.render '.length
  );
  const laterMacroArgumentCompletions = await providers.completion.provideCompletionItems(
    laterMacroArgumentDocument,
    beforeLaterArgumentPosition
  );
  assert.deepStrictEqual(laterMacroArgumentCompletions, []);
  assert(providers.completionTriggerCharacters.includes(' '));
  assert(providers.completionTriggerCharacters.includes('='));
  // A part of a name after the dot is completed as well
  const memberPartialDocument = new Document(mainUri, '<#list colors as color>\n  <@box name=color.technicalName red=color.red color.te />\n</#list>');
  const memberPartialCompletions = await providers.completion.provideCompletionItems(
    memberPartialDocument, memberPartialDocument.positionAt(memberPartialDocument.getText().indexOf('color.te />') + 'color.te'.length)
  );
  assert.deepStrictEqual(memberPartialCompletions.map((item) => item.label), ['red', 'technicalName']);
  const partialNamespaceDocument = new Document(mainUri, `${mainText}\n\${cards.th`);
  const partialNamespaceCompletions = await providers.completion.provideCompletionItems(
    partialNamespaceDocument, partialNamespaceDocument.positionAt(partialNamespaceDocument.getText().length)
  );
  assert(partialNamespaceCompletions.some((item) => item.insertText === 'theme'));
  const compoundText = '<#macro m><#local config+={"name":"${FARBEN?size}_${config.name}"}/></#macro>';
  const compoundDocument = new Document(mainUri, compoundText);
  const compoundDefinition = await providers.definition.provideDefinition(compoundDocument, compoundDocument.positionAt(compoundText.indexOf('config.name') + 3));
  assert.strictEqual(compoundDefinition.range.start.character, '<#macro m><#local '.length);

  // A member of a loop variable: the variable is the definition, and its members are the ones the template uses
  const loopText = '<#list colors as color>\n  <@box name=color.technicalName red=color.red />\n</#list>';
  const loopDocument = new Document(mainUri, loopText);
  const colorOffset = loopText.indexOf('color.red') + 2;
  assert.strictEqual((await providers.definition.provideDefinition(loopDocument, loopDocument.positionAt(colorOffset))).range.start.character, '<#list colors as '.length);
  assert.strictEqual((await providers.references.provideReferences(loopDocument, loopDocument.positionAt(colorOffset), {})).length, 2);
  assert(await providers.hover.provideHover(loopDocument, loopDocument.positionAt(colorOffset)));
  const memberDocument = new Document(mainUri, loopText.replace('color.red />', 'color.red color. />'));
  const memberCompletions = await providers.completion.provideCompletionItems(
    memberDocument, memberDocument.positionAt(memberDocument.getText().indexOf('color. />') + 'color.'.length)
  );
  assert.deepStrictEqual(memberCompletions.map((item) => item.label), ['red', 'technicalName']);

  // The loop variables of <@macro ; a, b> are known in its nested content, up to </@macro> or </@>
  const loopCallText = '<@repeat count=4 ; c, halfc>\n  ${c} ${halfc}\n</@repeat>\n<@box ; c>${c}</@>\n${';
  const loopCallDocument = new Document(mainUri, loopCallText);
  // Definitions are located in the document as it is opened.
  const savedMainText = files.get(mainUri.fsPath);
  files.set(mainUri.fsPath, loopCallText);
  const nestedLoopDefinition = await providers.definition.provideDefinition(loopCallDocument, loopCallDocument.positionAt(loopCallText.indexOf('halfc}')));
  assert.strictEqual(nestedLoopDefinition.range.start.character, '<@repeat count=4 ; c, '.length);
  const innerDefinition = await providers.definition.provideDefinition(loopCallDocument, loopCallDocument.positionAt(loopCallText.indexOf('c}</@>')));
  assert.deepStrictEqual([innerDefinition.range.start.line, innerDefinition.range.start.character], [3, '<@box ; '.length]);
  files.set(mainUri.fsPath, savedMainText);
  // Every definition in a macro with loop variables is a valid range; the parameters of the
  // macro, also in the arguments of <#nested>, lead to their declaration.
  {
    const sampleText = [
      '<#macro repeat count>',
      '  <#list 1..count as x>',
      '    <#nested x, x/2, x==count>',
      '  </#list>',
      '</#macro>',
      '<@repeat count=4 ; c, halfc, last>',
      '  ${c}. ${halfc}<#if last> Last!</#if>',
      '</@repeat>',
      '<@repeat count=2 ; c>${c}</@repeat>'
    ].join('\n');
    files.set(mainUri.fsPath, sampleText);
    const sampleDocument = new Document(mainUri, sampleText);
    for (let offset = 0; offset < sampleText.length; offset += 1) {
      const found = await providers.definition.provideDefinition(sampleDocument, sampleDocument.positionAt(offset));
      for (const { range: { start, end } } of [].concat(found || [])) {
        assert([start.line, start.character, end.line, end.character].every(Number.isInteger), `${offset}`);
        assert(start.line < end.line || (start.line === end.line && start.character <= end.character), `${offset}`);
      }
    }
    const countDefinition = await providers.definition.provideDefinition(
      sampleDocument, sampleDocument.positionAt(sampleText.indexOf('==count') + 3));
    assert.deepStrictEqual([countDefinition.range.start.line, countDefinition.range.start.character], [0, '<#macro repeat '.length]);
    // References to a loop variable of the call lead to the argument of <#nested> that gives
    // its value, and stay in the call; renaming leaves the arguments alone.
    const referencesOf = async (needle, shift = 0) =>
      (await providers.references.provideReferences(sampleDocument, sampleDocument.positionAt(sampleText.indexOf(needle) + shift), {}))
        .map(({ range }) => [range.start.line, range.start.character, range.end.character]);
    assert.deepStrictEqual(await referencesOf('${c}', 2), [[6, 4, 5], [2, 13, 14]]);
    assert.deepStrictEqual(await referencesOf('halfc,'), [[6, 10, 15], [2, 16, 19]]);
    assert.deepStrictEqual(await referencesOf('last>'), [[6, 21, 25], [2, 21, 29]]);
    const renameEdits = await providers.rename.provideRenameEdits(
      sampleDocument, sampleDocument.positionAt(sampleText.indexOf('halfc,')), 'half');
    assert.deepStrictEqual(renameEdits.get(mainUri).map(({ range }) => range.start.line).sort(), [5, 6]);
    files.set(mainUri.fsPath, savedMainText);
  }
  const nestedCompletionLabels = async (offset) =>
    (await providers.completion.provideCompletionItems(loopCallDocument, loopCallDocument.positionAt(offset))).map((item) => item.label);
  const insideLabels = await nestedCompletionLabels(loopCallText.indexOf('${c}') + 2);
  assert(insideLabels.includes('c') && insideLabels.includes('halfc'));
  const afterLabels = await nestedCompletionLabels(loopCallText.length);
  assert(!afterLabels.includes('c') && !afterLabels.includes('halfc'));

  // Values of arguments and expressions of directives offer variables, not argument names
  for (const tail of [
    '<@cards.render title=', '<@cards.render title=!', '<@cards.render title=theme + ', '<@cards.render title=[',
    '<@cards.render title={"a": ', '<@cards.render title=theme!', '<@cards.render title=theme className=',
    '<@cards.render title=${', '<#assign q = ', '<#if ', '<#if x == ', '<#list '
  ]) {
    const valueDocument = new Document(mainUri, `${mainText}\n${tail}`);
    const valueCompletions = await providers.completion.provideCompletionItems(valueDocument, valueDocument.positionAt(valueDocument.getText().length));
    assert(valueCompletions.some((item) => item.insertText === 'pageTitle'), tail);
    assert(!valueCompletions.some((item) => item.kind === vscode.CompletionItemKind.Property), tail);
  }
  for (const tail of ['<#assign q', '<#list items as ', '<@cards.render title=theme ']) {
    const nameDocument = new Document(mainUri, `${mainText}\n${tail}`);
    const nameCompletions = await providers.completion.provideCompletionItems(nameDocument, nameDocument.positionAt(nameDocument.getText().length));
    assert(!nameCompletions.some((item) => item.insertText === 'pageTitle'), tail);
  }

  // Semantic highlighting of parameters and variables
  assert.deepStrictEqual(providers.semanticTokensLegend.tokenTypes, ['parameter', 'variable', 'namespace', 'macro', 'function']);
  assert.deepStrictEqual(providers.semanticTokensLegend.tokenModifiers, ['local']);
  const coloredText = '<#include "../lib/cards.ftl">\n<#assign own = theme>\n<#macro box label>\n  <#local text = label + own>${text}\n</#macro>\n<@render title=total(own) />${nested.funcTest(1)}';
  const coloredDocument = new Document(mainUri, coloredText);
  const coloredTokens = await providers.semanticTokens.provideDocumentSemanticTokens(coloredDocument);
  assert.deepStrictEqual(
    coloredTokens.map((token) => [coloredDocument.getText(token.range), token.range.start.line, token.type, token.modifiers.join()]),
    [
      ['own', 1, 'variable', ''],
      ['theme', 1, 'variable', ''],
      ['box', 2, 'macro', ''],
      ['label', 2, 'variable', 'local'],
      ['text', 3, 'variable', 'local'],
      ['label', 3, 'variable', 'local'],
      ['own', 3, 'variable', ''],
      ['text', 3, 'variable', 'local'],
      ['render', 5, 'macro', ''],
      ['title', 5, 'parameter', ''],
      ['total', 5, 'function', ''],
      ['own', 5, 'variable', ''],
      ['nested', 5, 'namespace', ''],
      ['funcTest', 5, 'function', '']
    ]
  );

  // Parameters of a macro: definition, references, and rename inside the macro
  const labelDeclaration = coloredText.indexOf('label>');
  const labelUse = coloredText.indexOf('label + own');
  const parameterDefinition = await providers.definition.provideDefinition(coloredDocument, coloredDocument.positionAt(labelUse));
  assert.strictEqual(coloredDocument.offsetAt(parameterDefinition.range.start), labelDeclaration);
  const parameterReferences = await providers.references.provideReferences(coloredDocument, coloredDocument.positionAt(labelDeclaration), {});
  assert.deepStrictEqual(parameterReferences.map(({ range }) => coloredDocument.offsetAt(range.start)), [labelUse]);
  const parameterPrepare = await providers.rename.prepareRename(coloredDocument, coloredDocument.positionAt(labelUse));
  assert.strictEqual(parameterPrepare.placeholder, 'label');
  const parameterEdits = await providers.rename.provideRenameEdits(coloredDocument, coloredDocument.positionAt(labelUse), 'caption');
  assert.deepStrictEqual(
    parameterEdits.get(mainUri).map((edit) => coloredDocument.offsetAt(edit.range.start)).sort((a, b) => a - b),
    [labelDeclaration, labelUse]
  );
  assert(parameterEdits.get(mainUri).every((edit) => edit.newText === 'caption'));

  // Extract the selection to a macro
  const extractText = '<#macro card title>\n  <#list items as item>\n    <p>${item.name} ${title} ${other}</p>\n  </#list>\n</#macro>\n';
  const extractDocument = new Document(mainUri, extractText);
  const extractRange = new Range(
    extractDocument.positionAt(extractText.indexOf('    <p>')),
    extractDocument.positionAt(extractText.indexOf('</p>') + '</p>'.length)
  );
  const extractActions = providers.codeActions.provideCodeActions(extractDocument, extractRange);
  assert.deepStrictEqual(extractActions.map((action) => [action.title, action.kind, action.command.command]), [
    ['Extract to macro', 'refactor.extract', 'freemarker.extractMacro'],
    ['Surround with <#list>', 'refactor.rewrite', 'freemarker.surroundWith'],
    ['Surround with <#if>', 'refactor.rewrite', 'freemarker.surroundWith'],
    ['Wrap with abbreviation…', 'refactor.rewrite', 'freemarker.wrapWithAbbreviation']
  ]);
  assert.deepStrictEqual(providers.codeActions.provideCodeActions(extractDocument, new Range(0, 0, 0, 0)), []);
  inputName = 'itemRow';
  await registeredCommands['freemarker.extractMacro'](extractDocument, extractRange);
  const extractEdits = appliedEdits[appliedEdits.length - 1].get(mainUri);
  assert.strictEqual(extractEdits[0].newText, '    <@itemRow item=item title=title />');
  assert.strictEqual(
    extractEdits[1].newText,
    '\n\n<#macro itemRow item title>\n    <p>${item.name} ${title} ${other}</p>\n</#macro>'
  );
  assert.strictEqual(extractDocument.offsetAt(extractEdits[1].range.start), extractText.indexOf('</#macro>') + '</#macro>'.length);
  const cutRange = new Range(
    extractDocument.positionAt(extractText.indexOf('<#list')),
    extractDocument.positionAt(extractText.indexOf('</p>') + '</p>'.length)
  );
  await registeredCommands['freemarker.extractMacro'](extractDocument, cutRange);
  assert.strictEqual(shownWarnings.length, 1);

  // Surround the selection with <#list> or <#if>
  const snippets = [];
  vscode.window.activeTextEditor = { document: extractDocument, options: {}, insertSnippet: async (snippet, range) => snippets.push([snippet.value, range]) };
  await registeredCommands['freemarker.surroundWith'](extractDocument, extractRange, 'if');
  assert.strictEqual(snippets[0][0], '    <#if ${1:condition}>\n        <p>\\${item.name\\} \\${title\\} \\${other\\}</p>\n    </#if>');
  assert.strictEqual(extractDocument.offsetAt(snippets[0][1].start), extractText.indexOf('    <p>'));
  // A selection in the middle of a line is widened to the whole line
  await registeredCommands['freemarker.surroundWith'](extractDocument, new Range(
    extractDocument.positionAt(extractText.indexOf('${item.name}')),
    extractDocument.positionAt(extractText.indexOf('${title}') - 1)
  ), 'list');
  assert.strictEqual(
    snippets[1][0],
    '    <#list ${1:items} as ${2:item}>\n        <p>\\${item.name\\} \\${title\\} \\${other\\}</p>\n    </#list>'
  );
  await registeredCommands['freemarker.surroundWith'](extractDocument, cutRange, 'if');
  assert.strictEqual(shownWarnings.length, 2);

  // Wrap with abbreviation: whole lines get a tag per line, a part of a line stays on it
  inputName = 'div.row>#if[item.visible]';
  await registeredCommands['freemarker.wrapWithAbbreviation'](extractDocument, extractRange);
  assert.strictEqual(snippets[2][0], [
    '    <div class="row">',
    '        <#if item.visible>',
    '            <p>\\${item.name\\} \\${title\\} \\${other\\}</p>',
    '        </#if>',
    '    </div>'
  ].join('\n'));
  assert.deepStrictEqual([snippets[2][1].start, snippets[2][1].end], [new Position(2, 0), new Position(2, extractText.split('\n')[2].length)]);
  const titleStart = extractText.indexOf('${title}');
  inputName = 'strong';
  await registeredCommands['freemarker.wrapWithAbbreviation'](extractDocument, new Range(
    extractDocument.positionAt(titleStart), extractDocument.positionAt(titleStart + '${title}'.length)));
  assert.strictEqual(snippets[3][0], '<strong>\\${title\\}</strong>');
  assert.strictEqual(extractDocument.offsetAt(snippets[3][1].start), titleStart);
  // A selection to the start of the next line covers the lines before it
  const listLines = 'a\nb\n';
  const listDocument = new Document(mainUri, listLines);
  vscode.window.activeTextEditor = { document: listDocument, options: { insertSpaces: true, tabSize: 2 }, insertSnippet: async (snippet, range) => snippets.push([snippet.value, range]) };
  inputName = 'ul>li*';
  await registeredCommands['freemarker.wrapWithAbbreviation'](listDocument, new Range(0, 0, 2, 0));
  assert.strictEqual(snippets[4][0], '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>');
  inputName = 'li*3';
  await registeredCommands['freemarker.wrapWithAbbreviation'](listDocument, new Range(0, 0, 2, 0));
  assert.strictEqual(shownWarnings[shownWarnings.length - 1], 'Wrap with abbreviation: Only * without a number is supported: one element for each line.');
  vscode.window.activeTextEditor = { document: extractDocument, options: {}, insertSnippet: async (snippet, range) => snippets.push([snippet.value, range]) };
  vscode.window.activeTextEditor = undefined;

  // Extract an expression to a function, <#local>, or <#assign>
  const expressionText = [
    '<#macro card title>',
    '  <#list items as item>',
    '    <p>${item.name?upper_case + " " + title}</p>',
    '    <#if item.price * 2 gt 10>x<#elseif (item.price > 5)>y</#if>',
    '  </#list>',
    '</#macro>',
    '${a + b}'
  ].join('\n');
  const expressionDocument = new Document(mainUri, expressionText);
  const selectText = (needle, from = 0) => {
    const start = expressionText.indexOf(needle, from);
    return new Range(expressionDocument.positionAt(start), expressionDocument.positionAt(start + needle.length));
  };
  const extracted = async (kind, needle, name, from) => {
    inputName = name;
    const edits = appliedEdits.length;
    const warnings = shownWarnings.length;
    await registeredCommands[`freemarker.extract${kind}`](expressionDocument, selectText(needle, from));
    if (shownWarnings.length > warnings) return shownWarnings[shownWarnings.length - 1];
    if (appliedEdits.length === edits) return undefined;
    return appliedEdits[appliedEdits.length - 1].get(mainUri)
      .map((edit) => [expressionDocument.offsetAt(edit.range.start), expressionDocument.offsetAt(edit.range.end), edit.newText]);
  };
  const actionTitles = (needle) => providers.codeActions.provideCodeActions(expressionDocument, selectText(needle))
    .map((action) => action.title);
  const labelExpression = 'item.name?upper_case + " " + title';
  const labelStart = expressionText.indexOf(labelExpression);
  assert.deepStrictEqual(actionTitles(labelExpression).slice(0, 4),
    ['Extract to function', 'Extract to <#local>', 'Extract to <#assign>', 'Extract to macro']);
  assert.deepStrictEqual(actionTitles('a + b').slice(0, 3), ['Extract to function', 'Extract to <#assign>', 'Extract to macro']);
  assert.deepStrictEqual(actionTitles('" " + title').slice(0, 1), ['Extract to macro']);
  assert.deepStrictEqual(await extracted('Function', labelExpression, 'label'), [
    [labelStart, labelStart + labelExpression.length, 'label(item, title)'],
    [expressionText.indexOf('</#macro>') + '</#macro>'.length, expressionText.indexOf('</#macro>') + '</#macro>'.length,
      `\n\n<#function label item title>\n    <#return ${labelExpression}>\n</#function>`]
  ]);
  const listBody = expressionText.indexOf('    <p>');
  assert.deepStrictEqual(await extracted('Local', labelExpression, 'labelText'), [
    [listBody, listBody, `    <#local labelText = ${labelExpression}>\n`],
    [labelStart, labelStart + labelExpression.length, 'labelText']
  ]);
  // Before the <#if> of an <#elseif>, and a > that would end the tag in parentheses
  const ifLine = expressionText.indexOf('    <#if');
  const cheapStart = expressionText.indexOf('item.price > 5');
  assert.deepStrictEqual(await extracted('Assign', '(item.price > 5)', 'cheap'), [
    [ifLine, ifLine, '    <#assign cheap = (item.price > 5)>\n'],
    [cheapStart - 1, cheapStart + 'item.price > 5'.length + 1, 'cheap']
  ]);
  assert.deepStrictEqual(await extracted('Assign', 'item.price > 5', 'cheap'), [
    [ifLine, ifLine, '    <#assign cheap = (item.price > 5)>\n'],
    [cheapStart, cheapStart + 'item.price > 5'.length, 'cheap']
  ]);
  assert.deepStrictEqual(await extracted('Function', 'a + b', 'sum'), [
    [expressionText.indexOf('a + b'), expressionText.length - 1, 'sum()'],
    [expressionText.length, expressionText.length, '\n\n<#function sum>\n    <#return a + b>\n</#function>\n']
  ]);
  // Selections that are not a whole expression
  assert.strictEqual(await extracted('Assign', '" " + title', 'x'), 'Extract to <#assign>: Select a whole operand, or put parentheses around the expression.');
  assert.strictEqual(await extracted('Assign', 'item.price * 2', 'x'), 'Extract to <#assign>: Select a whole operand, or put parentheses around the expression.');
  assert.strictEqual(await extracted('Assign', 'name', 'x'), 'Extract to <#assign>: Select a whole expression, not a member or a built-in.');
  assert.strictEqual(await extracted('Assign', 'ite', 'x'), 'Extract to <#assign>: The selection cuts through a name.');
  assert.strictEqual(await extracted('Assign', 'items as item', 'x'), 'Extract to <#assign>: Select a single expression.');
  assert.strictEqual(await extracted('Assign', '<p>', 'x'), 'Extract to <#assign>: Select an expression in an interpolation, a macro call, or a directive.');
  assert.strictEqual(await extracted('Local', 'a + b', 'x'), 'Extract to <#local>: The selection is not inside a macro or function.');
  assert.strictEqual(await extracted('Assign', 'title', 'x'), 'Extract to <#assign>: Select an expression in an interpolation, a macro call, or a directive.');
  // Square bracket syntax
  const squareExpressionText = '[#assign total = price * (count + 1)]';
  const squareExpressionDocument = new Document(mainUri, squareExpressionText);
  const countStart = squareExpressionText.indexOf('count + 1');
  assert.deepStrictEqual(providers.codeActions.provideCodeActions(squareExpressionDocument, new Range(
    squareExpressionDocument.positionAt(countStart), squareExpressionDocument.positionAt(countStart + 9))).map((action) => action.title).slice(0, 2),
  ['Extract to function', 'Extract to [#assign]']);
  inputName = 'next';
  await registeredCommands['freemarker.extractAssign'](squareExpressionDocument, new Range(
    squareExpressionDocument.positionAt(countStart), squareExpressionDocument.positionAt(countStart + 9)));
  assert.deepStrictEqual(appliedEdits[appliedEdits.length - 1].get(mainUri).map((edit) => edit.newText), ['[#assign next = count + 1]\n', 'next']);

  // Interpolations in strings: definition and hover
  const stringUseText = `${mainText}\n<@cards.render title="Hi \${pageTitle}" />`;
  const stringUseDocument = new Document(mainUri, stringUseText);
  const stringUsePosition = stringUseDocument.positionAt(stringUseText.lastIndexOf('pageTitle') + 2);
  const stringUseDefinition = await providers.definition.provideDefinition(stringUseDocument, stringUsePosition);
  assert.strictEqual(stringUseDocument.offsetAt(stringUseDefinition.range.start), mainText.indexOf('pageTitle ='));
  const stringUseHover = await providers.hover.provideHover(stringUseDocument, stringUsePosition);
  assert(stringUseHover.contents[0].value.includes('pageTitle'));

  // Hashes of an imported template, used in the value of a parameter
  const hashUseText = '<#import "../lib/config.ftl" as config>\n<@m size=config.settings.editor.fontSize />';
  const hashUseDocument = new Document(mainUri, hashUseText);
  const configUri = uri('/virtual/work/lib/config.ftl');
  const configText = files.get(configUri.fsPath);
  for (const [segment, symbolText] of [['settings', 'settings ='], ['editor', '"editor"'], ['fontSize', '"fontSize"']]) {
    const hashPosition = hashUseDocument.positionAt(hashUseText.lastIndexOf(segment) + 1);
    const hashDefinition = await providers.definition.provideDefinition(hashUseDocument, hashPosition);
    assert.strictEqual(hashDefinition.uri.fsPath, configUri.fsPath, segment);
    assert(new Document(configUri, configText).offsetAt(hashDefinition.range.start) >= configText.indexOf(symbolText.replace(/"/g, '')), segment);
    const hashHover = await providers.hover.provideHover(hashUseDocument, hashPosition);
    assert(hashHover, segment);
  }

  // Template paths of import and include
  const pathCompletionsAt = async (text, targetUri = mainUri) => {
    const pathDocument = new Document(targetUri, text);
    const items = await providers.completion.provideCompletionItems(pathDocument, pathDocument.positionAt(text.length));
    return [...items].sort((left, right) => left.sortText.localeCompare(right.sortText));
  };
  const pathLabels = async (text, targetUri) => (await pathCompletionsAt(text, targetUri)).map((item) => item.label);
  assert.deepStrictEqual(await pathLabels('<#import "'), ['../', 'caller.ftl', 'shared.ftl']);
  assert.deepStrictEqual(await pathLabels("<#include '"), ['../', 'caller.ftl', 'shared.ftl']);
  assert.deepStrictEqual(await pathLabels('<#import "../'), ['lib/', 'pages/']);
  assert.deepStrictEqual(
    await pathLabels('<#import "../lib/ca'),
    ['cards.ftl', 'config.ftl', 'nested.ftl', 'toolkit-shared.ftl', 'toolkit.ftl']
  );
  assert.deepStrictEqual(await pathLabels('<#include "/'), []);
  assert.deepStrictEqual(await pathLabels('<#include "/pages/'), []);
  assert.deepStrictEqual(await pathLabels('[#import "../lib/'), [
    'cards.ftl', 'config.ftl', 'nested.ftl', 'toolkit-shared.ftl', 'toolkit.ftl'
  ]);
  assert.deepStrictEqual(await pathLabels('<#import "../lib/cards.ftl" as '), []);
  assert.deepStrictEqual(await pathLabels('<#assign path = "'), []);
  const pathItems = await pathCompletionsAt('<#import "../lib/ca');
  assert.strictEqual(pathItems[0].kind, vscode.CompletionItemKind.File);
  assert.deepStrictEqual(pathItems[0].range.start, new Position(0, '<#import "../lib/'.length));
  assert.strictEqual(pathItems[0].command, undefined);
  const folderItem = (await pathCompletionsAt('<#import "'))[0];
  assert.strictEqual(folderItem.kind, vscode.CompletionItemKind.Folder);
  assert.strictEqual(folderItem.insertText, '../');
  assert.strictEqual(folderItem.command.command, 'editor.action.triggerSuggest');
  settings.templateRoots = ['lib'];
  assert.deepStrictEqual(await pathLabels('<#import "/'), ['cards.ftl', 'config.ftl', 'nested.ftl', 'toolkit-shared.ftl', 'toolkit.ftl']);
  assert.deepStrictEqual(await pathLabels('<#import "'), ['../', 'caller.ftl', 'shared.ftl', 'cards.ftl', 'config.ftl', 'nested.ftl', 'toolkit-shared.ftl', 'toolkit.ftl']);
  delete settings.templateRoots;

  const snippetDocument = new Document(mainUri, `${mainText}\nass`);
  const snippetCompletions = await providers.completion.provideCompletionItems(
    snippetDocument,
    snippetDocument.positionAt(snippetDocument.getText().length)
  );
  assert(snippetCompletions.some((item) => item.label === 'Assign variable'));

  const nestedDefinitionOffset = mainText.indexOf('toolkit.nested.render') + 'toolkit.nested.'.length;
  const nestedDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, nestedDefinitionOffset)
  );
  assert.strictEqual(nestedDefinition.uri.fsPath, '/virtual/work/lib/nested.ftl');

  const nestedVariableOffset = mainText.indexOf('toolkit.nested.label') + 'toolkit.nested.'.length;
  const nestedVariableDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, nestedVariableOffset)
  );
  assert.strictEqual(nestedVariableDefinition.uri.fsPath, '/virtual/work/lib/nested.ftl');
  assert.strictEqual(
    nestedVariableDefinition.range.start.character,
    '<#assign '.length
  );

  const includedDefinitionOffset = mainText.indexOf('toolkit.included') + 'toolkit.'.length;
  const includedDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, includedDefinitionOffset)
  );
  assert.strictEqual(includedDefinition.uri.fsPath, '/virtual/work/lib/toolkit-shared.ftl');

  const nestedCompletionOffset = mainText.indexOf('toolkit.nested.render') + 'toolkit.nested.'.length;
  const nestedCompletions = await providers.completion.provideCompletionItems(
    document,
    positionAt(mainText, nestedCompletionOffset)
  );
  assert(nestedCompletions.some((item) => item.label === 'render()'));
  assert(nestedCompletions.some((item) => item.label === 'label = "Nested"'));

  const toolkitCompletionOffset = mainText.indexOf('toolkit.nested.render') + 'toolkit.'.length;
  const toolkitCompletions = await providers.completion.provideCompletionItems(
    document,
    positionAt(mainText, toolkitCompletionOffset)
  );
  assert(toolkitCompletions.some((item) => item.label === 'included()'));
  assert(toolkitCompletions.some((item) => item.label === 'nested'));
  assert(!toolkitCompletions.some((item) => item.label === '_privateNested'));

  const privateDefinitionOffset = mainText.indexOf('<@cards._hidden') + '<@cards.'.length + 1;
  const privateDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, privateDefinitionOffset)
  );
  assert.strictEqual(privateDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  assert.strictEqual(privateDefinition.range.start.line, positionAt(
    files.get('/virtual/work/lib/cards.ftl'),
    files.get('/virtual/work/lib/cards.ftl').indexOf('<#macro _hidden')
  ).line);

  const privateFunctionDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, mainText.indexOf('cards._hiddenFunction') + 'cards.'.length + 1)
  );
  assert.strictEqual(privateFunctionDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');

  const privateVariableDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, mainText.indexOf('cards._internal') + 'cards.'.length + 1)
  );
  assert.strictEqual(privateVariableDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');

  const privateNestedOffset = mainText.indexOf('toolkit._privateNested.render') + 'toolkit.'.length + 2;
  const privateNestedDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, privateNestedOffset)
  );
  assert.strictEqual(privateNestedDefinition.uri.fsPath, '/virtual/work/lib/nested.ftl');

  const privateNestedMemberOffset = mainText.indexOf('toolkit._privateNested.render') + 'toolkit._privateNested.'.length + 1;
  const privateNestedMemberDefinition = await providers.definition.provideDefinition(
    document,
    positionAt(mainText, privateNestedMemberOffset)
  );
  assert.strictEqual(privateNestedMemberDefinition.uri.fsPath, '/virtual/work/lib/nested.ftl');

  const cardsUri = uri('/virtual/work/lib/cards.ftl');
  const cardsText = files.get(cardsUri.fsPath);
  const cardsDocument = new Document(cardsUri, cardsText);
  const internalMacroOffset = cardsText.indexOf('_helper />') + 2;
  const internalMacroDefinition = await providers.definition.provideDefinition(
    cardsDocument,
    cardsDocument.positionAt(internalMacroOffset)
  );
  assert.strictEqual(internalMacroDefinition.uri.fsPath, cardsUri.fsPath);

  const pageTitleReferences = await providers.references.provideReferences(
    document,
    positionAt(mainText, variableOffset),
    { includeDeclaration: true }
  );
  assert.strictEqual(pageTitleReferences.length, 1);
  const pageTitleUsages = await providers.references.provideReferences(
    document,
    positionAt(mainText, variableOffset),
    { includeDeclaration: false }
  );
  assert.strictEqual(pageTitleUsages.length, 1);

  const themeReferences = await providers.references.provideReferences(
    document,
    positionAt(mainText, namespaceVariableOffset),
    { includeDeclaration: true }
  );
  assert.strictEqual(themeReferences.length, 2);

  const layoutReferences = await providers.references.provideReferences(
    document,
    positionAt(mainText, localOffset),
    { includeDeclaration: true }
  );
  assert.strictEqual(layoutReferences.length, 3);
  assert(layoutReferences.some((location) =>
    location.uri.fsPath === mainUri.fsPath
    && location.range.start.line === positionAt(
      mainText,
      mainText.indexOf('<@layout>content</@') + '<@layout>content</@'.length
    ).line
    && location.range.start.character === '<@layout>content</@'.length
  ));

  const renderReferences = await providers.references.provideReferences(
    document,
    positionAt(mainText, memberOffset),
    { includeDeclaration: true }
  );
  assert.strictEqual(renderReferences.length, 4);

  const functionDeclarationOffset = cardsText.indexOf('total items') + 1;
  const functionReferences = await providers.references.provideReferences(
    cardsDocument,
    cardsDocument.positionAt(functionDeclarationOffset),
    { includeDeclaration: true }
  );
  assert.strictEqual(functionReferences.length, 1);
  assert.strictEqual(functionReferences[0].uri.fsPath, mainUri.fsPath);
  assert.strictEqual(
    functionReferences[0].range.start.character,
    positionAt(mainText, mainText.indexOf('cards.total(1)') + 'cards.'.length).character
  );
  const functionCallReferences = await providers.references.provideReferences(
    document,
    positionAt(mainText, mainText.indexOf('cards.total(1)') + 'cards.total('.length - 1),
    { includeDeclaration: true }
  );
  assert.strictEqual(functionCallReferences.length, 1);

  const hiddenMacroOffset = cardsText.indexOf('<#macro _hidden') + '<#macro '.length + 1;
  const hiddenMacroReferences = await providers.references.provideReferences(
    cardsDocument,
    cardsDocument.positionAt(hiddenMacroOffset),
    { includeDeclaration: false }
  );
  assert.strictEqual(hiddenMacroReferences.length, 1);
  assert.strictEqual(hiddenMacroReferences[0].uri.fsPath, mainUri.fsPath);

  const hiddenFunctionOffset = cardsText.indexOf('_hiddenFunction value') + 1;
  const hiddenFunctionReferences = await providers.references.provideReferences(
    cardsDocument,
    cardsDocument.positionAt(hiddenFunctionOffset),
    { includeDeclaration: false }
  );
  assert.strictEqual(hiddenFunctionReferences.length, 1);
  assert.strictEqual(hiddenFunctionReferences[0].uri.fsPath, mainUri.fsPath);

  const hiddenVariableOffset = cardsText.indexOf('_internal =') + 1;
  const hiddenVariableReferences = await providers.references.provideReferences(
    cardsDocument,
    cardsDocument.positionAt(hiddenVariableOffset),
    { includeDeclaration: false }
  );
  assert.strictEqual(hiddenVariableReferences.length, 1);
  assert.strictEqual(hiddenVariableReferences[0].uri.fsPath, mainUri.fsPath);

  const nestedUri = uri('/virtual/work/lib/nested.ftl');
  const nestedText = files.get(nestedUri.fsPath);
  const nestedDocument = new Document(nestedUri, nestedText);
  const nestedMacroOffset = nestedText.indexOf('<#macro render>') + '<#macro '.length + 1;
  const nestedMacroReferences = await providers.references.provideReferences(
    nestedDocument,
    nestedDocument.positionAt(nestedMacroOffset),
    { includeDeclaration: false }
  );
  assert.strictEqual(nestedMacroReferences.length, 2);

  const macroDeclarationOffset = cardsText.indexOf('<#macro render') + '<#macro '.length + 1;
  const macroDeclarationNavigation = await providers.definition.provideDefinition(
    cardsDocument,
    cardsDocument.positionAt(macroDeclarationOffset)
  );
  assert(Array.isArray(macroDeclarationNavigation));
  assert.strictEqual(macroDeclarationNavigation.length, 4);

  const functionDeclarationNavigation = await providers.definition.provideDefinition(
    cardsDocument,
    cardsDocument.positionAt(functionDeclarationOffset)
  );
  assert(Array.isArray(functionDeclarationNavigation));
  assert.strictEqual(functionDeclarationNavigation.length, 1);

  // Rename provider tests
  const pageTitleOffset = mainText.indexOf('pageTitle =') + 1;
  const pageTitlePrepare = await providers.rename.prepareRename(document, positionAt(mainText, pageTitleOffset));
  assert(pageTitlePrepare);
  assert.strictEqual(pageTitlePrepare.placeholder, 'pageTitle');

  const renderCallOffset = mainText.indexOf('<@cards.render') + '<@cards.'.length + 1;
  const renderPrepare = await providers.rename.prepareRename(document, positionAt(mainText, renderCallOffset));
  assert(renderPrepare);
  assert.strictEqual(renderPrepare.placeholder, 'render');

  const invalidPrepare = await providers.rename.prepareRename(document, positionAt(mainText, 0));
  assert.strictEqual(invalidPrepare, undefined);

  const pageTitleEdits = await providers.rename.provideRenameEdits(document, positionAt(mainText, pageTitleOffset), 'newTitle');
  assert(pageTitleEdits);
  assert(pageTitleEdits.has(mainUri));
  assert.strictEqual(pageTitleEdits.get(mainUri).length, 2);
  assert(pageTitleEdits.get(mainUri).every((edit) => edit.newText === 'newTitle'));

  const renderEdits = await providers.rename.provideRenameEdits(cardsDocument, cardsDocument.positionAt(macroDeclarationOffset), 'displayCard');
  assert(renderEdits);
  assert(renderEdits.has(cardsUri));
  assert.strictEqual(renderEdits.get(cardsUri).length, 1);
  assert.strictEqual(renderEdits.get(cardsUri)[0].newText, 'displayCard');
  assert(renderEdits.has(mainUri));
  assert.strictEqual(renderEdits.get(mainUri).length, 2);
  assert(renderEdits.get(mainUri).every((edit) => edit.newText === 'displayCard'));

  // Renaming a parameter of a macro renames the named arguments of its calls
  const titleParameterOffset = cardsText.indexOf('title className') + 1;
  const titleParameterEdits = await providers.rename.provideRenameEdits(cardsDocument, cardsDocument.positionAt(titleParameterOffset), 'heading');
  assert.strictEqual(titleParameterEdits.get(cardsUri).length, 1);
  const callerUri = uri('/virtual/work/pages/caller.ftl');
  const callerText = files.get(callerUri.fsPath);
  assert.deepStrictEqual(
    titleParameterEdits.get(callerUri).map((edit) => edit.range.start.character),
    [callerText.indexOf('title="A"'), callerText.indexOf('title="C"')]
  );
  assert(titleParameterEdits.get(callerUri).every((edit) => edit.newText === 'heading'));

  const sharedUri = uri('/virtual/work/pages/shared.ftl');
  const sharedText = files.get(sharedUri.fsPath);
  const sharedDocument = new Document(sharedUri, sharedText);
  const layoutOffset = sharedText.indexOf('layout') + 1;
  const layoutEdits = await providers.rename.provideRenameEdits(sharedDocument, sharedDocument.positionAt(layoutOffset), 'pageLayout');
  assert(layoutEdits);
  assert.strictEqual(layoutEdits.get(sharedUri).length, 1);
  assert.strictEqual(layoutEdits.get(mainUri).length, 3);
  assert(layoutEdits.get(mainUri).every((edit) => edit.newText === 'pageLayout'));

  await assert.rejects(
    async () => {
      await providers.rename.provideRenameEdits(document, positionAt(mainText, pageTitleOffset), '123invalid');
    },
    /not a valid FreeMarker identifier/
  );
  await assert.rejects(
    async () => {
      await providers.rename.provideRenameEdits(document, positionAt(mainText, pageTitleOffset), 'bad-name');
    },
    /not a valid FreeMarker identifier/
  );

  const nonExistentRename = await providers.rename.provideRenameEdits(document, positionAt(mainText, 0), 'validName');
  assert.strictEqual(nonExistentRename, undefined);

  // HTML tags are renamed together with their other tag
  const htmlText = '<div class="a">\n  <div><br><#if a><p>text</p></#if></div>\n</div>\n<span>';
  const htmlDocument = new Document(mainUri, htmlText);
  const tagRanges = (ranges) => ranges.map((range) => [htmlDocument.offsetAt(range.start), htmlDocument.offsetAt(range.end)]);
  const outerClose = htmlText.lastIndexOf('</div>') + 2;
  const innerOpen = htmlText.indexOf('<div><br>') + 1;
  const innerClose = htmlText.indexOf('</div>') + 2;
  assert.strictEqual(providers.linkedEditing, undefined);
  const innerTagEdits = await providers.rename.provideRenameEdits(htmlDocument, htmlDocument.positionAt(innerOpen), 'main');
  assert.deepStrictEqual(
    innerTagEdits.get(mainUri).map((item) => htmlDocument.offsetAt(item.range.start)),
    [innerOpen, innerClose]
  );
  for (const unpaired of ['class', '<br', '<span']) {
    const offset = htmlText.indexOf(unpaired) + unpaired.length;
    assert.strictEqual(await providers.rename.prepareRename(htmlDocument, htmlDocument.positionAt(offset)), undefined);
  }
  assert.strictEqual(await providers.rename.prepareRename(htmlDocument, htmlDocument.positionAt(outerClose + 1)), undefined);
  assert.strictEqual(
    await providers.rename.provideRenameEdits(htmlDocument, htmlDocument.positionAt(outerClose + 1), 'section'),
    undefined
  );
  assert.deepStrictEqual(
    tagRanges([(await providers.rename.prepareRename(htmlDocument, htmlDocument.positionAt(2))).range]),
    [[1, 4]]
  );
  const tagEdits = await providers.rename.provideRenameEdits(htmlDocument, htmlDocument.positionAt(2), 'section');
  assert.deepStrictEqual(
    tagEdits.get(mainUri).map((item) => [htmlDocument.offsetAt(item.range.start), item.newText]),
    [[1, 'section'], [outerClose, 'section']]
  );
  await assert.rejects(
    () => providers.rename.provideRenameEdits(htmlDocument, htmlDocument.positionAt(2), 'not valid'),
    /not a valid HTML tag name/
  );

  // Rename function from call site
  const totalOffset = mainText.indexOf('cards.total') + 'cards.'.length + 1;
  const totalPrepare = await providers.rename.prepareRename(document, positionAt(mainText, totalOffset));
  assert(totalPrepare);
  assert.strictEqual(totalPrepare.placeholder, 'total');
  const totalEdits = await providers.rename.provideRenameEdits(document, positionAt(mainText, totalOffset), 'calcSum');
  assert(totalEdits);
  assert.strictEqual(totalEdits.get(cardsUri).length, 1);
  assert.strictEqual(totalEdits.get(cardsUri)[0].newText, 'calcSum');
  assert.strictEqual(totalEdits.get(mainUri).length, 1);
  assert.strictEqual(totalEdits.get(mainUri)[0].newText, 'calcSum');

  // Rename hash member
  const fontOffset = mainText.indexOf('editor.fontSize') + 'editor.'.length + 1;
  const fontPrepare = await providers.rename.prepareRename(document, positionAt(mainText, fontOffset));
  assert(fontPrepare);
  assert.strictEqual(fontPrepare.placeholder, 'fontSize');
  const fontEdits = await providers.rename.provideRenameEdits(document, positionAt(mainText, fontOffset), 'size');
  assert(fontEdits);
  assert.strictEqual(fontEdits.get(mainUri).length, 3);
  assert(fontEdits.get(mainUri).every((edit) => edit.newText === 'size'));

  // Rename prepare on closing macro tag
  const closingLayoutOffset = mainText.indexOf('</@layout>') + '</@'.length + 1;
  const closingLayoutPrepare = await providers.rename.prepareRename(document, positionAt(mainText, closingLayoutOffset));
  assert(closingLayoutPrepare);
  assert.strictEqual(closingLayoutPrepare.placeholder, 'layout');

  // Renaming an alias renames its import and its uses, not an alias of the same name in another template
  const aliasEditsOf = (edits) => Object.fromEntries(edits.entries().map(([target, items]) =>
    [target.fsPath, items.map((item) => [item.range.start.line, item.range.start.character, item.newText])]));
  const cardsAliasUse = mainText.indexOf('<@cards.render') + '<@'.length + 1;
  const cardsAliasPrepare = await providers.rename.prepareRename(document, positionAt(mainText, cardsAliasUse));
  assert.strictEqual(cardsAliasPrepare.placeholder, 'cards');
  assert.strictEqual(document.offsetAt(cardsAliasPrepare.range.start), cardsAliasUse - 1);
  const cardsAliasEdits = await providers.rename.provideRenameEdits(document, positionAt(mainText, cardsAliasUse), 'card');
  assert.deepStrictEqual(Object.keys(aliasEditsOf(cardsAliasEdits)), [mainUri.fsPath]);
  const cardsAliasOffsets = cardsAliasEdits.get(mainUri).map((edit) => document.offsetAt(edit.range.start));
  assert.deepStrictEqual(cardsAliasOffsets, [
    mainText.indexOf('as cards>') + 3,
    ...[...mainText.matchAll(/[@{]cards\./g)].map((match) => match.index + 1)
  ]);
  assert.strictEqual(cardsAliasOffsets.length, 11);
  assert(cardsAliasEdits.get(mainUri).every((edit) => edit.newText === 'card'));
  const declarationAliasEdits = await providers.rename.provideRenameEdits(
    document, positionAt(mainText, mainText.indexOf('as cards>') + 4), 'card');
  assert.deepStrictEqual(aliasEditsOf(declarationAliasEdits), aliasEditsOf(cardsAliasEdits));
  assert.strictEqual(
    (await providers.references.provideReferences(document, positionAt(mainText, cardsAliasUse))).length, 10
  );
  await assert.rejects(
    () => providers.rename.provideRenameEdits(document, positionAt(mainText, cardsAliasUse), 'toolkit'),
    /already the alias of another import/
  );

  // An alias of an imported template, renamed where it is used
  const nestedAliasUse = mainText.indexOf('toolkit.nested.render') + 'toolkit.'.length + 1;
  const toolkitUri = uri('/virtual/work/lib/toolkit.ftl');
  assert.deepStrictEqual(
    aliasEditsOf(await providers.rename.provideRenameEdits(document, positionAt(mainText, nestedAliasUse), 'inner')),
    {
      [mainUri.fsPath]: [
        [positionAt(mainText, nestedAliasUse).line, '<@toolkit.'.length, 'inner'],
        [positionAt(mainText, mainText.indexOf('toolkit.nested.label')).line, '${toolkit.'.length, 'inner']
      ],
      [toolkitUri.fsPath]: [[0, files.get(toolkitUri.fsPath).indexOf('as nested') + 3, 'inner']]
    }
  );

  // Signature Help provider tests
  assert.deepStrictEqual(providers.signatureHelpTriggerCharacters, ['(', ',']);

  const totalCallOffset = mainText.indexOf('cards.total(1)') + 'cards.total('.length;
  const totalHelp = await providers.signatureHelp.provideSignatureHelp(document, positionAt(mainText, totalCallOffset));
  assert(totalHelp);
  assert.strictEqual(totalHelp.signatures.length, 1);
  assert.strictEqual(totalHelp.signatures[0].label, 'total(items, precision=2, label="compact")');
  assert.strictEqual(totalHelp.signatures[0].documentation.value, 'Calculates a total from the supplied values.');
  assert.strictEqual(totalHelp.signatures[0].parameters.length, 3);
  assert.strictEqual(totalHelp.signatures[0].parameters[0].label, 'items');
  assert.strictEqual(totalHelp.signatures[0].parameters[0].documentation.value, '*(Required)*');
  assert.strictEqual(totalHelp.signatures[0].parameters[1].label, 'precision=2');
  assert.strictEqual(totalHelp.signatures[0].parameters[1].documentation.value, 'Default: `2`');
  assert.strictEqual(totalHelp.signatures[0].parameters[2].label, 'label="compact"');
  assert.strictEqual(totalHelp.signatures[0].parameters[2].documentation.value, 'Default: `"compact"`');
  assert.strictEqual(totalHelp.activeSignature, 0);
  assert.strictEqual(totalHelp.activeParameter, 0);

  const totalSecondDoc = new Document(mainUri, `${mainText}\n\${cards.total(1, `);
  const totalSecondHelp = await providers.signatureHelp.provideSignatureHelp(
    totalSecondDoc,
    totalSecondDoc.positionAt(totalSecondDoc.getText().length)
  );
  assert(totalSecondHelp);
  assert.strictEqual(totalSecondHelp.activeParameter, 1);

  const totalThirdDoc = new Document(mainUri, `${mainText}\n\${cards.total(1, 2, `);
  const totalThirdHelp = await providers.signatureHelp.provideSignatureHelp(
    totalThirdDoc,
    totalThirdDoc.positionAt(totalThirdDoc.getText().length)
  );
  assert(totalThirdHelp);
  assert.strictEqual(totalThirdHelp.activeParameter, 2);

  const nestedFuncDoc = new Document(mainUri, `${mainText}\n\${toolkit.nested.funcTest("wert", `);
  const nestedFuncHelp = await providers.signatureHelp.provideSignatureHelp(
    nestedFuncDoc,
    nestedFuncDoc.positionAt(nestedFuncDoc.getText().length)
  );
  assert(nestedFuncHelp);
  assert.strictEqual(nestedFuncHelp.signatures[0].label, 'funcTest(wert, fallback="standard")');
  assert.strictEqual(nestedFuncHelp.activeParameter, 1);

  const hiddenFuncDoc = new Document(mainUri, `${mainText}\n\${cards._hiddenFunction(1`);
  const hiddenFuncHelp = await providers.signatureHelp.provideSignatureHelp(
    hiddenFuncDoc,
    hiddenFuncDoc.positionAt(hiddenFuncDoc.getText().length)
  );
  assert(hiddenFuncHelp);
  assert.strictEqual(hiddenFuncHelp.signatures[0].label, '_hiddenFunction(value)');
  assert.strictEqual(hiddenFuncHelp.activeParameter, 0);

  const outsideHelp = await providers.signatureHelp.provideSignatureHelp(document, positionAt(mainText, 0));
  assert.strictEqual(outsideHelp, undefined);

  const builtinUri = uri('/virtual/work/pages/builtins.ftl');
  const builtinCompletionsAt = (text) => {
    const builtinDocument = new Document(builtinUri, text);
    return providers.completion.provideCompletionItems(builtinDocument, builtinDocument.positionAt(text.length));
  };
  assert(providers.completionTriggerCharacters.includes('?'));
  const builtinCompletions = await builtinCompletionsAt('<#assign title = "Home">\n${title?');
  assert(builtinCompletions.some((item) => item.insertText === 'upper_case' && item.detail === 'string built-in'));
  assert(builtinCompletions.some((item) => item.label === 'replace(from, to, flags?)' && item.insertText === 'replace'));
  assert(builtinCompletions.some((item) => item.insertText === 'html' && item.tags.includes(vscode.CompletionItemTag.Deprecated)));
  assert(!builtinCompletions.some((item) => item.insertText === 'title'));
  assert((await builtinCompletionsAt('<#if title?up')).some((item) => item.insertText === 'upper_case'));
  assert((await builtinCompletionsAt('<@panel label=title?')).some((item) => item.insertText === 'upper_case'));
  assert(!(await builtinCompletionsAt('${title??')).some((item) => item.insertText === 'upper_case'));
  assert(!(await builtinCompletionsAt('<a href="page?')).some((item) => item.insertText === 'upper_case'));
  assert(!(await builtinCompletionsAt('${"page?')).some((item) => item.insertText === 'upper_case'));

  const builtinHoverAt = (text, word) => {
    const builtinDocument = new Document(builtinUri, text);
    return providers.hover.provideHover(builtinDocument, builtinDocument.positionAt(text.indexOf(word) + 1));
  };
  const builtinHover = await builtinHoverAt('${title?replace("a", "b")}', 'replace');
  assert(builtinHover.contents[0].value.includes('**built-in replace**'));
  assert(builtinHover.contents[0].value.includes('?replace(from, to, flags?)'));
  assert(builtinHover.contents[0].value.includes('Applies to: string'));
  assert.deepStrictEqual(builtinHover.range.start, new Position(0, 8));
  assert((await builtinHoverAt('${title?upperCase}', 'upperCase')).contents[0].value.includes('**built-in upper_case**'));
  assert((await builtinHoverAt('${title?html}', 'html')).contents[0].value.includes('Deprecated'));
  assert.strictEqual(await builtinHoverAt('${title?unknown_name}', 'unknown_name'), undefined);
  assert.strictEqual(await builtinHoverAt('<a href="page?trim">', 'trim'), undefined);

  const builtinHelpAt = (text) => {
    const builtinDocument = new Document(builtinUri, text);
    return providers.signatureHelp.provideSignatureHelp(builtinDocument, builtinDocument.positionAt(text.length));
  };
  const replaceHelp = await builtinHelpAt('${title?replace(');
  assert.strictEqual(replaceHelp.signatures[0].label, '?replace(from, to, flags?)');
  assert.deepStrictEqual(
    replaceHelp.signatures[0].parameters.map(({ label }) => replaceHelp.signatures[0].label.slice(...label)),
    ['from', 'to', 'flags?']
  );
  assert.strictEqual(replaceHelp.signatures[0].parameters[0].documentation.value, '*(Required)*');
  assert.strictEqual(replaceHelp.signatures[0].parameters[2].documentation.value, 'Optional');
  assert.strictEqual(replaceHelp.activeParameter, 0);
  assert.strictEqual((await builtinHelpAt('${title?replace("a, b", ')).activeParameter, 1);
  assert.strictEqual((await builtinHelpAt('<#if title?replace("a", "b", "r", ')).activeParameter, 2);
  assert.strictEqual((await builtinHelpAt('${item?item_cycle("a", "b", "c", "d", ')).activeParameter, 2);
  assert.strictEqual((await builtinHelpAt('${title?left_pad(title?index_of(')).signatures[0].label, '?index_of(substring, fromIndex?)');
  assert.strictEqual(await builtinHelpAt('${title?trim('), undefined);
  assert.strictEqual((await builtinHelpAt('${title?wrap(40, ')).signatures[0].label, '?wrap(width, firstPrefix?, otherPrefix?)');
  assert.strictEqual((await builtinHelpAt('${title?wrap(40, ')).activeParameter, 1);
  assert.strictEqual(await builtinHelpAt('${title?replace("a", "b")'), undefined);
  assert.strictEqual(await builtinHelpAt('${replace('), undefined);

  onDidOpenDocument(new Document(builtinUri, '${title?uper_case}'));
  assert.strictEqual(diagnosticEntries.get(builtinUri.fsPath).length, 1);
  assert(diagnosticEntries.get(builtinUri.fsPath)[0].message.includes('Did you mean ?upper_case?'));
  assert.deepStrictEqual(diagnosticEntries.get(builtinUri.fsPath)[0].range.start, new Position(0, 8));

  // Built-ins that fit the type of the expression are listed first.
  const firstBuiltins = async (text) => (await builtinCompletionsAt(text))
    .sort((left, right) => left.sortText.localeCompare(right.sortText))
    .slice(0, 3)
    .map((item) => item.detail);
  assert.deepStrictEqual(await firstBuiltins('<#assign title = "Home">\n${title?'), Array(3).fill('string built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#assign count = 3>\n${count?'), Array(3).fill('number built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#assign names = ["a", "b"]>\n${names?'), Array(3).fill('sequence built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#assign names = {"a": 1}>\n${names?'), ['hash built-in', 'hash built-in', 'number built-in']);
  assert.deepStrictEqual(await firstBuiltins('<#assign names = {"a": "b"}>\n${names.a?'), Array(3).fill('string built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#assign note>text</#assign>\n${note?'), Array(3).fill('string built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#list items as item>${item?'), Array(3).fill('loop variable built-in'));
  assert.deepStrictEqual(await firstBuiltins('${"text"?'), Array(3).fill('string built-in'));
  assert.deepStrictEqual(await firstBuiltins('${12.5?'), Array(3).fill('number built-in'));
  assert.deepStrictEqual(await firstBuiltins('${0xFF?'), Array(3).fill('number built-in'));
  assert.deepStrictEqual(await firstBuiltins('<#assign title = "Home">\n${title?trim?'), ['number built-in', 'expert built-in', 'node built-in']);
  assert.deepStrictEqual(await firstBuiltins('${unknown?'), ['number built-in', 'expert built-in', 'node built-in']);

  // Directives, end tags, and special variables
  assert(providers.completionTriggerCharacters.includes('#'));
  // A typed slash only asks for template paths, end tags are completed on their own.
  assert(providers.completionTriggerCharacters.includes('/'));
  const slashDocument = new Document(builtinUri, '<#assign a = 1>${a/');
  assert.deepStrictEqual(
    await providers.completion.provideCompletionItems(slashDocument, slashDocument.positionAt(19), undefined, { triggerCharacter: '/' }),
    []
  );
  const directiveCompletions = await builtinCompletionsAt('<#');
  assert(directiveCompletions.some((item) => item.label === 'list' && item.kind === vscode.CompletionItemKind.Keyword));
  assert(directiveCompletions.some((item) => item.label === 'foreach' && item.tags.includes(vscode.CompletionItemTag.Deprecated)));
  assert(!directiveCompletions.some((item) => item.kind === vscode.CompletionItemKind.Snippet));
  assert((await builtinCompletionsAt('<#li')).some((item) => item.label === 'list'));
  assert.deepStrictEqual(await builtinCompletionsAt('<#if a><#list xs as x><#sep>text</'), []);
  assert.deepStrictEqual(await builtinCompletionsAt('<main><section>text</'), []);
  settings.tagSyntax = 'squareBracket';
  assert.deepStrictEqual(await builtinCompletionsAt('[#if ready][/'), []);
  delete settings.tagSyntax;
  assert.deepStrictEqual(await builtinCompletionsAt('<#if a></#if></#'), []);
  const closedTagDocument = new Document(builtinUri, '<#if a></#>');
  assert.deepStrictEqual(
    (await providers.completion.provideCompletionItems(closedTagDocument, new Position(0, 10))).map((item) => item.insertText),
    []
  );

  const specialCompletions = await builtinCompletionsAt('${.');
  assert(specialCompletions.some((item) => item.label === 'now' && item.detail === 'special variable'));
  assert((await builtinCompletionsAt('<#if .main')).some((item) => item.label === 'main_template_name'));
  assert(!(await builtinCompletionsAt('${user.')).some((item) => item.detail === 'special variable'));
  assert(!(await builtinCompletionsAt('${1.')).some((item) => item.detail === 'special variable'));
  assert(!(await builtinCompletionsAt('<p>Text.')).some((item) => item.detail === 'special variable'));

  const directiveHover = await builtinHoverAt('<#list xs as x></#list>', 'list');
  assert(directiveHover.contents[0].value.includes('**directive list**'));
  assert(directiveHover.contents[0].value.includes('<#list sequence as item>'));
  assert((await builtinHoverAt('${a}</#list>', 'list')).contents[0].value.includes('**directive list**'));
  assert.strictEqual(await builtinHoverAt('<#unknown>', 'unknown'), undefined);
  assert((await builtinHoverAt('${.now}', 'now')).contents[0].value.includes('**special variable .now**'));
  assert((await builtinHoverAt('${.mainTemplateName}', 'mainTemplateName')).contents[0].value.includes('.main_template_name'));

  // Problems found with the workspace index
  const indexedIssues = async (text) => {
    const indexedDocument = new Document(uri('/virtual/work/pages/checked.ftl'), text);
    onDidOpenDocument(indexedDocument);
    await new Promise((resolve) => setImmediate(resolve));
    return (diagnosticEntries.get(indexedDocument.uri.fsPath) || []).map((entry) => [entry.message, entry.severity]);
  };
  assert.deepStrictEqual(await indexedIssues([
    '<#import "../lib/cards.ftl" as cards>',
    '<#include "shared.ftl">',
    '<#include "/pages/shared.ftl">',
    '<#include "missing.ftl" ignore_missing=true>',
    '<#include "${folder}/dynamic.ftl">',
    '<#include folder + "/dynamic.ftl">',
    '<@cards.render title="A" />',
    '<@cards.render "A" />',
    '<@cards._hidden />',
    '<@layout />',
    '<@fromDataModel.render />',
    '<@fromDataModel />'
  ].join('\n')), []);
  assert.deepStrictEqual(await indexedIssues([
    '<#import "../lib/cards.ftl" as cards>',
    '<#import "../lib/missing.ftl" as missing>',
    '<#include "nowhere.ftl">',
    '<@cards.rendr title="A" />',
    '<@cards.render className="x">card</@cards.render>',
    '<@cards.render />',
    '<#else>'
  ].join('\n')), [
    ['<#else> must be directly inside <#if> or <#list>.', vscode.DiagnosticSeverity.Error],
    ['Template "../lib/missing.ftl" was not found in the workspace or the configured template roots.', vscode.DiagnosticSeverity.Warning],
    ['Template "nowhere.ftl" was not found in the workspace or the configured template roots.', vscode.DiagnosticSeverity.Warning],
    ['"rendr" is not defined in namespace "cards" (cards.ftl).', vscode.DiagnosticSeverity.Warning],
    ['Missing required parameter "title" for macro "render".', vscode.DiagnosticSeverity.Warning],
    ['Missing required parameter "title" for macro "render".', vscode.DiagnosticSeverity.Warning]
  ]);
  // Wrong aliases are errors: in a macro call, and after a namespace
  assert.deepStrictEqual(await indexedIssues([
    '<#import "../lib/cards.ftl" as cards>',
    '<#import "../lib/toolkit.ftl" as toolkit>',
    '<#import "../lib/missing.ftl" as missing>',
    '<#assign hash = {"render": 1}>',
    '<#macro m ns><@ns.render /></#macro>',
    '<@cardz.render title="A" />',
    '<@toolkit.nestd.render />',
    '${toolkit.nestd.label}',
    '<@toolkit.nested.render />',
    '<@toolkit._privateNested.render />',
    '<@missing.render />',
    '<@hash.render />',
    '${user.name}'
  ].join('\n')), [
    ['Template "../lib/missing.ftl" was not found in the workspace or the configured template roots.', vscode.DiagnosticSeverity.Warning],
    ['"cardz" is not the alias of an <#import>.', vscode.DiagnosticSeverity.Error],
    ['"nestd" is not the alias of an <#import> in namespace "toolkit" (toolkit.ftl).', vscode.DiagnosticSeverity.Error],
    ['"nestd" is not the alias of an <#import> in namespace "toolkit" (toolkit.ftl).', vscode.DiagnosticSeverity.Error],
    ['"user" is not declared in this template or the ones it includes or imports. It may come from the data model.', vscode.DiagnosticSeverity.Information]
  ]);
  assert.deepStrictEqual(await indexedIssues('[#import "../lib/cards.ftl" as cards]\n[@cardz.render title="A" /]'), [
    ['"cardz" is not the alias of an [#import].', vscode.DiagnosticSeverity.Error]
  ]);
  // An included template sees the aliases of the template that includes it.
  const partialUri = uri('/virtual/work/pages/partial.ftl');
  const partialDocument = new Document(partialUri, '<@cards.render title="A" /><@cardz.render />');
  onDidOpenDocument(partialDocument);
  assert.deepStrictEqual(await indexedIssues(['<#import "../lib/cards.ftl" as cards>', '<#include "partial.ftl">'].join('\n')), []);
  onDidOpenDocument(partialDocument);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(diagnosticEntries.get(partialUri.fsPath).map((entry) => entry.message), ['"cardz" is not the alias of an <#import>.']);
  const undeclaredName = '"fromDataModel" is not declared in this template or the ones it includes or imports. It may come from the data model.';
  assert.deepStrictEqual(await indexedIssues('${fromDataModel}'), [[undeclaredName, vscode.DiagnosticSeverity.Information]]);
  settings.validateUndeclaredNames = false;
  assert.deepStrictEqual(await indexedIssues('${fromDataModel}'), []);
  delete settings.validateUndeclaredNames;
  // The names in a tag that is not closed are checked without scanning to its end for each.
  const unclosedStart = Date.now();
  await indexedIssues('<#if ' + 'a.b '.repeat(40000));
  assert(Date.now() - unclosedStart < 3000, `${Date.now() - unclosedStart} ms`);
  // A comment that is not closed and is full of <#-- (or <#--( ) is checked, folded, and
  // highlighted in linear time.
  for (const unit of ['<#--', '<#--(', '[#--']) {
    const commentStart = Date.now();
    const commentText = unit.repeat(100000);
    await indexedIssues(commentText);
    const commentDocument = new Document(uri('/virtual/work/pages/checked.ftl'), commentText);
    providers.folding.provideFoldingRanges(commentDocument);
    await providers.semanticTokens.provideDocumentSemanticTokens(commentDocument);
    assert(Date.now() - commentStart < 3000, `${unit}: ${Date.now() - commentStart} ms`);
  }
  const missingTitleDocument = new Document(uri('/virtual/work/pages/checked.ftl'), '<#import "../lib/cards.ftl" as cards>\n<@cards.render />');
  onDidOpenDocument(missingTitleDocument);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(diagnosticEntries.get(missingTitleDocument.uri.fsPath)[0].range.start, new Position(1, 2));

  // Links, workspace symbols, folding, and matching tags
  const links = await providers.documentLinks.provideDocumentLinks(document);
  assert.deepStrictEqual(links.map((link) => link.target.fsPath), [
    '/virtual/work/lib/cards.ftl',
    '/virtual/work/lib/toolkit.ftl',
    '/virtual/work/lib/cards.ftl',
    '/virtual/work/pages/shared.ftl'
  ]);
  assert.deepStrictEqual(links[0].range.start, new Position(0, 10));
  assert.deepStrictEqual(links[0].range.end, new Position(0, 26));

  const foundSymbols = await providers.workspaceSymbols.provideWorkspaceSymbols('rend');
  assert.deepStrictEqual(
    foundSymbols.map((symbol) => [symbol.name, symbol.containerName]).sort(),
    [['render', 'cards.ftl'], ['render', 'nested.ftl']]
  );
  const cardsRender = foundSymbols.find((symbol) => symbol.containerName === 'cards.ftl');
  assert.strictEqual(cardsRender.kind, vscode.SymbolKind.Method);
  assert.deepStrictEqual(cardsRender.location.range.start, new Position(4, 8));
  const allSymbols = await providers.workspaceSymbols.provideWorkspaceSymbols('');
  assert(allSymbols.some((symbol) => symbol.name === 'theme' && symbol.kind === vscode.SymbolKind.Variable));
  assert(!allSymbols.some((symbol) => symbol.name === 'macroOnly' || symbol.name === 'product'));

  const selectionDocument = new Document(builtinUri, '<#if ready>\n<p>${name}</p>\n</#if>');
  const [selectionRange] = providers.selection.provideSelectionRanges(selectionDocument, [new Position(1, 6)]);
  const selectedTexts = [];
  for (let range = selectionRange; range; range = range.parent) {
    selectedTexts.push(selectionDocument.getText().slice(
      selectionDocument.offsetAt(range.range.start),
      selectionDocument.offsetAt(range.range.end)
    ));
  }
  assert.deepStrictEqual(selectedTexts, [
    'name',
    '${name}',
    '<p>${name}</p>',
    '\n<p>${name}</p>\n',
    '<#if ready>\n<p>${name}</p>\n</#if>'
  ]);

  const foldingDocument = new Document(builtinUri, [
    '<#-- Lists the',
    '     products. -->',
    '<#if ready>',
    '<ul>',
    '<#list products as product>',
    '<li>${product}</li>',
    '</#list>',
    '</ul>',
    '<#else>',
    '<p>',
    '  Loading',
    '</p>',
    '</#if>',
    '<#if inline>yes</#if>'
  ].join('\n'));
  assert.deepStrictEqual(
    providers.folding.provideFoldingRanges(foldingDocument)
      .map((range) => [range.start, range.end])
      .sort((left, right) => left[0] - right[0]),
    [[0, 1], [2, 7], [4, 5], [8, 11], [9, 10]]
  );
  assert.strictEqual(
    providers.folding.provideFoldingRanges(foldingDocument).find((range) => range.start === 0).kind,
    vscode.FoldingRangeKind.Comment
  );

  const highlightedTags = (position) => (providers.highlights.provideDocumentHighlights(foldingDocument, position) || [])
    .map((highlight) => foldingDocument.getText(highlight.range));
  assert.deepStrictEqual(highlightedTags(new Position(2, 2)), ['<#if', '<#else', '</#if']);
  assert.deepStrictEqual(highlightedTags(new Position(8, 4)), ['<#if', '<#else', '</#if']);
  assert.deepStrictEqual(highlightedTags(new Position(6, 3)), ['<#list', '</#list']);
  assert.deepStrictEqual(highlightedTags(new Position(5, 8)), []);

  // Square bracket syntax
  const squareUri = uri('/virtual/work/pages/square.ftl');
  const squareHeader = '[#import "../lib/cards.ftl" as cards]\n[#-- The page title. --]\n[#assign pageTitle = "Home"]\n[#macro box label size=1][/#macro]\n';
  const squareCompletionsAt = (text) => {
    const squareDocument = new Document(squareUri, squareHeader + text);
    return providers.completion.provideCompletionItems(squareDocument, squareDocument.positionAt(squareHeader.length + text.length));
  };
  assert((await squareCompletionsAt('[@cards.')).some((item) => item.insertText === 'render'));
  assert((await squareCompletionsAt('${cards.')).some((item) => item.insertText === 'total'));
  assert((await squareCompletionsAt('[@box ')).some((item) => item.insertText === 'label='));
  assert.deepStrictEqual((await squareCompletionsAt('[@box label="a" ')).map((item) => item.insertText), ['size=']);
  assert((await squareCompletionsAt('[#if pageTitle?')).some((item) => item.insertText === 'upper_case' && item.sortText.startsWith('0_')));
  const squareDirectives = await squareCompletionsAt('[#');
  assert.strictEqual(squareDirectives.find((item) => item.label === 'list').detail, '[#list sequence as item]...[#else]...[/#list]');
  assert(squareDirectives.find((item) => item.label === 'assign').documentation.value.includes('`[/#assign]`'));
  assert.deepStrictEqual(await squareCompletionsAt('[#if a > 1][#list xs as x][@box][/@box][/#'), []);
  assert.deepStrictEqual(await squareCompletionsAt('[#if a][@cards.render][/@'), []);
  const squareSnippets = await squareCompletionsAt('if');
  assert.strictEqual(
    squareSnippets.find((item) => item.label === 'If block').insertText.value,
    '[#if ${1:condition}]\n\t$0\n[/#if]'
  );
  assert.strictEqual((await squareCompletionsAt('ftlc')).find((item) => item.label === 'FreeMarker comment').insertText.value, '[#--\n\t$0\n--]');
  assert.strictEqual((await squareCompletionsAt('interp')).find((item) => item.label === 'Interpolation').insertText.value, '${${1:expression}}$0');

  const squareText = `${squareHeader}[#if pageTitle?has_content]\n[@cards.render title=pageTitle /]\n[@box label=pageTitle]x[/@box]\n[#else]\n${'${pageTitle}'}\n[/#if]\n[@cards.render /]\n[#case 1]`;
  const squareDocument = new Document(squareUri, squareText);
  files.set(squareUri.fsPath, squareText);
  const squarePosition = (needle, shift = 1) => squareDocument.positionAt(squareText.indexOf(needle) + shift);
  const squareHover = async (needle, shift) => (await providers.hover.provideHover(squareDocument, squarePosition(needle, shift))).contents[0].value;
  assert((await squareHover('pageTitle?')).includes('[#assign pageTitle = "Home"]'));
  assert((await squareHover('pageTitle?')).includes('The page title.'));
  assert((await squareHover('box label=')).includes('[#macro box label size=1]'));
  assert((await squareHover('[#if pageTitle', 3)).includes('[#if condition]...[#elseif condition]...[#else]...[/#if]'));
  assert((await squareHover('has_content')).includes('**built-in has_content**'));
  const squareDefinition = await providers.definition.provideDefinition(squareDocument, squarePosition('render title'));
  assert.strictEqual(squareDefinition.uri.fsPath, '/virtual/work/lib/cards.ftl');
  const squareReferences = await providers.references.provideReferences(squareDocument, squarePosition('pageTitle?'));
  assert.deepStrictEqual(squareReferences.map((reference) => reference.range.start.line), [4, 5, 6, 8]);
  const squareOutline = await providers.documentSymbols.provideDocumentSymbols(squareDocument);
  assert.deepStrictEqual(squareOutline.map((symbol) => symbol.name), ['cards', 'pageTitle', 'box']);
  assert.deepStrictEqual(squareOutline[1].range.start, new Position(2, 0));
  assert.strictEqual((await providers.documentLinks.provideDocumentLinks(squareDocument))[0].target.fsPath, '/virtual/work/lib/cards.ftl');

  onDidOpenDocument(squareDocument);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(diagnosticEntries.get(squareUri.fsPath).map((entry) => entry.message), [
    '[#case] must be directly inside [#switch].',
    'Missing required parameter "title" for macro "render".'
  ]);
  assert.deepStrictEqual(
    providers.folding.provideFoldingRanges(squareDocument).map((range) => [range.start, range.end]),
    [[4, 6], [7, 8]]
  );
  assert.deepStrictEqual(
    providers.highlights.provideDocumentHighlights(squareDocument, squarePosition('[#else]', 2))
      .map((highlight) => squareDocument.getText(highlight.range)),
    ['[#if', '[#else', '[/#if']
  );
  const squareFormat = providers.formatting.provideDocumentFormattingEdits(
    new Document(squareUri, '[#if ready]\n<p>Ready</p>\n[/#if]'),
    { insertSpaces: true, tabSize: 2 }
  );
  assert.strictEqual(squareFormat[0].newText, '[#if ready]\n  <p>Ready</p>\n[/#if]');
  const squareHelp = await providers.signatureHelp.provideSignatureHelp(
    new Document(squareUri, `${squareHeader}[#if cards.total(pageTitle?length > 2, `),
    new Position(4, 38)
  );
  assert.strictEqual(squareHelp.signatures[0].label, 'total(items, precision=2, label="compact")');
  assert.strictEqual(squareHelp.activeParameter, 1);

  // Square bracket interpolations are a project-wide setting.
  settings.interpolationSyntax = 'squareBracket';
  assert((await squareCompletionsAt('[=cards.')).some((item) => item.insertText === 'total'));
  assert((await squareCompletionsAt('[=pageTitle?')).some((item) => item.insertText === 'upper_case'));
  assert(!(await squareCompletionsAt('${pageTitle?')).some((item) => item.insertText === 'upper_case'));
  assert.strictEqual((await squareCompletionsAt('interp')).find((item) => item.label === 'Interpolation').insertText.value, '[=${1:expression}]$0');
  const interpolationDocument = new Document(squareUri, `${squareHeader}[=pageTitle?uper_case]`);
  assert((await providers.hover.provideHover(interpolationDocument, new Position(4, 4))).contents[0].value.includes('[#assign pageTitle = "Home"]'));
  onDidOpenDocument(interpolationDocument);
  assert(diagnosticEntries.get(squareUri.fsPath)[0].message.includes('Did you mean ?upper_case?'));
  delete settings.interpolationSyntax;

  // Moving templates and folders updates the import and include paths that lead to and from them.
  for (const fsPath of ['/virtual/work/pages/main.ftl', '/virtual/work/lib/cards.ftl']) {
    onDidOpenDocument(new Document(uri(fsPath), files.get(fsPath)));
  }
  const moveFiles = async (moves) => {
    const event = { files: moves.map(([from, to]) => ({ oldUri: uri(from), newUri: uri(to) })) };
    const waits = [];
    onWillRenameFiles({ ...event, waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
    const editCount = appliedEdits.length;
    await onDidRenameFiles(event);
    if (appliedEdits.length === editCount) return {};
    const result = {};
    for (const [target, edits] of appliedEdits[appliedEdits.length - 1].entries()) {
      result[target.fsPath] = edits.map((edit) => [edit.range.start.line, edit.range.start.character, edit.newText]);
    }
    return result;
  };

  settings.updatePathsOnFileMove = 'always';
  // Files are saved before templates are moved, but not before other files are.
  await moveFiles([['/virtual/work/notes.txt', '/virtual/work/docs/notes.txt']]);
  assert.deepStrictEqual(saveAllCalls, []);
  const movedFile = await moveFiles([['/virtual/work/lib/cards.ftl', '/virtual/work/lib/ui/cards.ftl']]);
  assert.deepStrictEqual(saveAllCalls, [false]);
  assert.deepStrictEqual(movedFile['/virtual/work/pages/main.ftl'], [[0, 10, '../lib/ui/cards.ftl'], [2, 10, '../lib/ui/cards.ftl']]);
  assert.deepStrictEqual(movedFile['/virtual/work/pages/caller.ftl'], [[0, 10, '../lib/ui/cards.ftl']]);
  // The moved template itself, under its new name, including an import inside a macro.
  assert.deepStrictEqual(movedFile['/virtual/work/lib/ui/cards.ftl'], [[0, 10, '../nested.ftl'], [4, 79, '../nested.ftl']]);
  assert(!('/virtual/work/lib/cards.ftl' in movedFile));

  // A renamed template in the same folder.
  const renamedFile = await moveFiles([['/virtual/work/lib/nested.ftl', '/virtual/work/lib/inner.ftl']]);
  assert.deepStrictEqual(renamedFile['/virtual/work/lib/toolkit.ftl'], [[0, 10, 'inner.ftl'], [1, 10, 'inner.ftl']]);

  // A moved folder: paths between templates inside it stay as they are.
  const movedFolder = await moveFiles([['/virtual/work/pages', '/virtual/work/views/pages']]);
  assert.deepStrictEqual(movedFolder['/virtual/work/views/pages/main.ftl'], [
    [0, 10, '../../lib/cards.ftl'], [1, 10, '../../lib/toolkit.ftl'], [2, 10, '../../lib/cards.ftl']
  ]);
  assert.deepStrictEqual(movedFolder['/virtual/work/views/pages/caller.ftl'], [[0, 10, '../../lib/cards.ftl']]);

  // A template read from the disk starts with its byte order mark, which the editor does not count.
  for (const [fsPath, text] of [
    ['/virtual/work/bom/a/x.ftl', '\uFEFF<#import "../b/y.ftl" as y>\r\n<#include "../b/y.ftl">'],
    ['/virtual/work/bom/b/y.ftl', 'text']
  ]) {
    files.set(fsPath, text);
    onDidOpenDocument(new Document(uri(fsPath), text));
  }
  assert.deepStrictEqual(await moveFiles([['/virtual/work/bom/a', '/virtual/work/bom/c/a']]), {
    '/virtual/work/bom/c/a/x.ftl': [[0, 10, '../../b/y.ftl'], [1, 11, '../../b/y.ftl']]
  });

  // Paths from the workspace root keep their leading slash, and paths without an extension stay without one.
  const rootedUri = uri('/virtual/work/pages/rooted.ftl');
  onDidOpenDocument(new Document(rootedUri, '<#import "/lib/cards.ftl" as c>\n<#include "./shared">\n<#include "lib/config.ftl">'));
  const rooted = await moveFiles([
    ['/virtual/work/lib/cards.ftl', '/virtual/work/shared/cards.ftl'],
    ['/virtual/work/pages/shared.ftl', '/virtual/work/pages/common/shared.ftl'],
    ['/virtual/work/lib/config.ftl', '/virtual/work/lib/settings/config.ftl']
  ]);
  assert.deepStrictEqual(rooted[rootedUri.fsPath], [
    [0, 10, '/shared/cards.ftl'], [1, 11, './common/shared'], [2, 11, 'lib/settings/config.ftl']
  ]);

  // Templates that nothing leads to need no edits, and the setting can turn the update off.
  assert.deepStrictEqual(await moveFiles([['/virtual/work/lib/toolkit-shared.ftl', '/virtual/work/lib/toolkit-shared.ftl']]), {});
  settings.updatePathsOnFileMove = 'never';
  assert.deepStrictEqual(await moveFiles([['/virtual/work/lib/nested.ftl', '/virtual/work/nested.ftl']]), {});

  settings.updatePathsOnFileMove = 'prompt';
  informationAnswer = 'No';
  assert.deepStrictEqual(await moveFiles([['/virtual/work/lib/nested.ftl', '/virtual/work/nested.ftl']]), {});
  assert.strictEqual(shownInformation[shownInformation.length - 1].message, 'Update the import and include paths in 2 templates?');
  informationAnswer = 'Always';
  assert(Object.keys(await moveFiles([['/virtual/work/lib/nested.ftl', '/virtual/work/nested.ftl']])).length);
  assert.deepStrictEqual(updatedSettings[updatedSettings.length - 1], { key: 'updatePathsOnFileMove', value: 'always', target: 1 });
  delete settings.updatePathsOnFileMove;

  await squareBracketMirror(initialFiles);
  await javaObjects(subscriptions);

  console.log('Extension integration tests passed.');
}

// The same template in square bracket syntax: <#if x> becomes [#if x], <#-- c --> becomes [#-- c --].
// Every offset stays the same.
function toSquareBracketSyntax(text) {
  const characters = text.split('');
  for (let index = 0; index < text.length; index += 1) {
    if (text.startsWith('<#--', index)) {
      const end = text.indexOf('-->', index);
      characters[index] = '[';
      // A comment that goes on after this text, or that started before it.
      if (end < 0) continue;
      characters[end + 2] = ']';
      index = end + 2;
    } else if (text.startsWith('-->', index)) {
      characters[index + 2] = ']';
      index += 2;
    } else if (text[index] === '<' && /^\/?[#@]/.test(text.slice(index + 1, index + 3))) {
      let quote = null;
      let depth = 0;
      for (let inner = index + 1; inner < text.length; inner += 1) {
        const character = text[inner];
        if (quote) {
          if (character === '\\') inner += 1;
          else if (character === quote) quote = null;
        } else if (character === '"' || character === "'") {
          quote = character;
        } else if ('([{'.includes(character)) {
          depth += 1;
        } else if (')]}'.includes(character)) {
          depth -= 1;
        } else if (character === '>' && depth === 0) {
          characters[index] = '[';
          characters[inner] = ']';
          index = inner;
          break;
        }
      }
    }
  }
  return characters.join('');
}

// Every feature gives the same answers for templates in square bracket syntax as for the
// same templates in angle bracket syntax, with the tags in the answers written in square brackets.
async function squareBracketMirror(initialFiles) {
  const mirrorFiles = new Map(initialFiles);
  mirrorFiles.set('/virtual/work/pages/mirror.ftl', [
    '<#ftl output_format="HTML">',
    '<#import "../lib/cards.ftl" as cards>',
    '<#include "shared.ftl">',
    '<#-- A box with a label. -->',
    '<#macro box label size=1 extra...>',
    '  <#local doubled = size * 2>',
    '  <div class="box">${label}: ${doubled}<#nested></div>',
    '</#macro>',
    '<#function twice value><#return value * 2></#function>',
    '<#assign items = ["a", "b"]>',
    '<#assign config = {"color": {"name": "red"}}>',
    '<#if (items?size > 1) && config.color.name == "red">',
    '  <#list items as item>',
    '    <@box label=item size=twice(item?index)>${item?upper_case}</@box>',
    '  <#else>',
    '    <@cards.render title="none" />',
    '  </#list>',
    '<#elseif items?has_content>',
    '  <@layout>${cards.total(1, 2)}</@layout>',
    '</#if>',
    '<#switch items?size><#case 1>one<#break><#default>many</#switch>',
    '<#attempt>${config.color.name}<#recover>failed</#attempt>',
    '<p>${twice(3)} ${cards.theme}</p>'
  ].join('\n'));
  const canonical = (value) => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      if ('fsPath' in value) return value.fsPath;
      if (value instanceof Map) return canonical([...value.entries()]);
      if (typeof value.entries === 'function' && value._edits) return canonical(value.entries());
      return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item !== 'function')
        .map(([key, item]) => [key, canonical(item)]));
    }
    return value;
  };
  // The angle bracket answers, with their tags written like the square bracket ones, and
  // their interpolations as [=x] where the templates use that syntax. ${1:x} is a snippet placeholder.
  const translated = (value, interpolations) => JSON.parse(JSON.stringify(value), (_key, item) => {
    if (typeof item !== 'string') return item;
    // A tag that is not finished stays as it is; the cursor is in it.
    const tags = toSquareBracketSyntax(item).replace(/<([#@][A-Za-z_])/g, '[$1');
    return interpolations
      ? tags.replace('${${1:expression}}', '[=${1:expression}]').replace(/\\?\$\{(?!\d+:)([^{}]*?)\\?\}/g, '[=$1]')
      : tags;
  });

  const answers = async (syntax) => {
    files.clear();
    for (const [fsPath, text] of mirrorFiles) {
      files.set(fsPath, syntax === 'angle' ? text
        : syntax === 'square' ? toSquareBracketSyntax(text)
          : toSquareBracketSyntax(text).replace(/\$\{([^{}"]*)\}/g, '[=$1]'));
    }
    if (syntax === 'squareInterpolation') settings.interpolationSyntax = 'squareBracket';
    extension.activate({ subscriptions: [] });
    const result = {};
    for (const [fsPath, text] of files) {
      const document = new Document(uri(fsPath), text);
      const attempt = async (call) => {
        try {
          return canonical(await call());
        } catch (error) {
          return `Error: ${error.message}`;
        }
      };
      result[`${fsPath} symbols`] = await attempt(() => providers.documentSymbols.provideDocumentSymbols(document));
      result[`${fsPath} tokens`] = await attempt(() => providers.semanticTokens.provideDocumentSemanticTokens(document));
      result[`${fsPath} folding`] = await attempt(() => providers.folding.provideFoldingRanges(document));
      result[`${fsPath} links`] = await attempt(() => providers.documentLinks.provideDocumentLinks(document));
      result[`${fsPath} format`] = await attempt(() => providers.formatting.provideDocumentFormattingEdits(document, { tabSize: 2, insertSpaces: true }));
      onDidOpenDocument(document);
      await new Promise((resolve) => setTimeout(resolve, 0));
      result[`${fsPath} diagnostics`] = canonical(diagnosticEntries.get(fsPath) || []);
      const lines = text.split('\n');
      const snippets = [];
      vscode.window.activeTextEditor = {
        document,
        options: { tabSize: 2, insertSpaces: true },
        insertSnippet: async (snippet, range) => { snippets.push([snippet.value, range]); }
      };
      inputName = 'extracted';
      for (let line = 0; line < lines.length; line += 1) {
        const range = new Range(line, 0, line, lines[line].length);
        const at = `${fsPath} line ${line}`;
        result[`${at} codeActions`] = canonical(providers.codeActions.provideCodeActions(document, range)
          .map((action) => [action.title, action.kind]));
        const warnings = shownWarnings.length;
        const edits = appliedEdits.length;
        await registeredCommands['freemarker.extractMacro'](document, range);
        for (const directive of ['if', 'list']) await registeredCommands['freemarker.surroundWith'](document, range, directive);
        inputName = 'div.box>#if';
        await registeredCommands['freemarker.wrapWithAbbreviation'](document, range);
        inputName = 'extracted';
        result[`${at} extract`] = canonical([appliedEdits.slice(edits), shownWarnings.slice(warnings), snippets.splice(0)]);
      }
      // The content of each interpolation, extracted to a function and a variable.
      for (const match of mirrorFiles.get(fsPath).matchAll(/\$\{([^{}]*)\}/g)) {
        const range = new Range(document.positionAt(match.index + 2), document.positionAt(match.index + 2 + match[1].length));
        const at = `${fsPath} expression ${match.index}`;
        result[`${at} codeActions`] = canonical(providers.codeActions.provideCodeActions(document, range).map((action) => action.title));
        const warnings = shownWarnings.length;
        const edits = appliedEdits.length;
        for (const kind of ['Function', 'Assign', 'Local']) await registeredCommands[`freemarker.extract${kind}`](document, range);
        inputName = '#list>b';
        await registeredCommands['freemarker.wrapWithAbbreviation'](document, range);
        inputName = 'extracted';
        result[`${at} extract`] = canonical([appliedEdits.slice(edits), shownWarnings.slice(warnings), snippets.splice(0)]);
      }
      vscode.window.activeTextEditor = undefined;
      for (let offset = 0; offset <= text.length; offset += 1) {
        const position = document.positionAt(offset);
        const at = `${fsPath}:${offset}`;
        result[`${at} hover`] = await attempt(() => providers.hover.provideHover(document, position));
        result[`${at} definition`] = await attempt(() => providers.definition.provideDefinition(document, position));
        result[`${at} references`] = await attempt(() => providers.references.provideReferences(document, position, {}));
        result[`${at} prepareRename`] = await attempt(() => providers.rename.prepareRename(document, position));
        result[`${at} rename`] = await attempt(() => providers.rename.provideRenameEdits(document, position, 'renamed'));
        result[`${at} highlights`] = await attempt(() => providers.highlights.provideDocumentHighlights(document, position));
        result[`${at} signatureHelp`] = await attempt(() => providers.signatureHelp.provideSignatureHelp(document, position));
        const prefix = new Document(uri(fsPath), text.slice(0, offset));
        result[`${at} completion`] = await attempt(() => providers.completion.provideCompletionItems(prefix, prefix.positionAt(offset)));
      }
    }
    result.workspaceSymbols = canonical(await providers.workspaceSymbols.provideWorkspaceSymbols(''));
    settings.updatePathsOnFileMove = 'always';
    const move = { files: [{ oldUri: uri('/virtual/work/lib/cards.ftl'), newUri: uri('/virtual/work/lib/ui/cards.ftl') }] };
    const waits = [];
    onWillRenameFiles({ ...move, waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
    const edits = appliedEdits.length;
    await onDidRenameFiles(move);
    result.move = canonical(appliedEdits.slice(edits));
    delete settings.updatePathsOnFileMove;
    return result;
  };

  const angle = await answers('angle');
  for (const syntax of ['square', 'squareInterpolation']) {
    const expected = translated(angle, syntax === 'squareInterpolation');
    const actual = JSON.parse(JSON.stringify(await answers(syntax)));
    for (const key of Object.keys(expected)) assert.deepStrictEqual(actual[key], expected[key], `${syntax} ${key}`);
  }
  delete settings.interpolationSyntax;
  files.clear();
  for (const [fsPath, text] of initialFiles) files.set(fsPath, text);
}

// Objects of the data model, whose classes the Java extension knows.
async function javaObjects(subscriptions) {
  const java = createFakeJava({ Position, Range, Document });
  const executeCommand = vscode.commands.executeCommand;
  const openTextDocument = vscode.workspace.openTextDocument;
  Object.assign(vscode.SymbolKind, java.SymbolKind);
  vscode.workspace.openTextDocument = async (target) => (java.files.has(String(target)) ? java.open(target) : openTextDocument(target));
  const modelPath = '/virtual/work/pages/model.ftl';
  const declarations = [
    '<#-- @ftlvariable name="user" type="com.example.User" -->',
    '<#-- @ftlvariable name="orders" type="java.util.List<com.example.Order>" -->',
    ''
  ].join('\n');
  // The template with the cursor at the |, after the declarations.
  const cursor = (text, head = declarations) => {
    const document = new Document(uri(modelPath), head + text.replace('|', ''));
    files.set(modelPath, document.text);
    return [document, document.positionAt(head.length + text.indexOf('|'))];
  };
  const labels = async (text, head) => {
    const items = await providers.completion.provideCompletionItems(...cursor(text, head));
    return items.map(({ label }) => (typeof label === 'string' ? label : `${label.label}${label.detail || ''}: ${label.description}`));
  };
  const messages = async (text, head = declarations) => {
    const document = new Document(uri(modelPath), head + text);
    onDidOpenDocument(document);
    for (let turn = 0; turn < 300; turn += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return (diagnosticEntries.get(modelPath) || []).map(({ message, range }) => [document.getText(range), message]);
  };

  // Without a Java extension, the variables are known, but not their members.
  assert.deepStrictEqual(await messages('${user.nmae} ${other}'), [
    ['other', '"other" is not declared in this template or the ones it includes or imports. It may come from the data model.']
  ]);
  assert((await labels('${us|}')).includes('user: User'));
  assert((await labels('${us|}')).includes('orders: List<Order>'));
  assert.deepStrictEqual(await labels('${user.name} ${user.|}'), ['name']);
  const [variableDocument, variablePosition] = cursor('${us|er.name}');
  const variableDefinition = await providers.definition.provideDefinition(variableDocument, variablePosition);
  assert.strictEqual(variableDefinition.uri.fsPath, modelPath);

  vscode.commands.executeCommand = (command, ...args) => (command.startsWith('vscode.execute') ? java.executeCommand(command, ...args) : executeCommand(command, ...args));
  vscode.extensions.getExtension = () => ({ id: 'redhat.java', activate: async () => ({ serverReady: async () => true }) });
  onDidChangeExtensions();
  await messages('');
  await new Promise((resolve) => setTimeout(resolve, 600));

  const members = await labels('${user.|}');
  assert(members.includes('name: String') && members.includes('getOrders(int limit): List<Order>') && members.includes('id: Long'));
  assert(!members.some((label) => /^(?:run|hidden|toString)\b/.test(label)));
  const orderMembers = await labels('${user.recent[0].|}');
  assert(orderMembers.includes('total: BigDecimal'));
  for (const text of [
    '${user.getOrders(3)[0].|}', '${user.getOrders(3)?sort_by("total")?first.|}', '${user.page.first().|}', '${(user.orders)[0].to|}',
    '<#list orders as order>${order.|}</#list>', '<#list orders><#items as o>${o.|}</#items></#list>',
    '<#assign first = user.orders[0]>${first.|}', '<#macro m><#local o = orders[0]>${o.|}</#macro>', '<#if orders[0].|', '<@m a=orders[0].|',
    '<#if orders?filter(o -> o.|)?has_content>', '<#list user.getOrders() as a><#list user.orders as b>${a.|}</#list></#list>'
  ]) assert.deepStrictEqual(await labels(text), orderMembers, text);
  const addressMembers = await labels('${user.address.|}');
  for (const text of ['<#list user.addresses as k, v>${v.|}</#list>', '${user.addresses.home.|}', '${user.addresses["a"].|}', '${user.addresses?values[0].|}', '${orders[0].shipTo.|}']) {
    assert.deepStrictEqual(await labels(text), addressMembers, text);
  }
  // Overloads with different types leave the type open.
  assert.deepStrictEqual(await labels('${user.find("a").|}'), []);
  // What the template declares hides the data model, and FreeMarker has no members for a string.
  for (const text of [
    '<#macro m user>${user.|}</#macro>', '<#assign user = 1>${user.|}', '<@m ; user>${user.|}</@m>', '${user.name.|}', '<#list orders as user, x>${user.|}</#list>'
  ]) assert.deepStrictEqual(await labels(text), [], text);
  const hashUser = await labels('<#assign user = {"own": 1}>${user.|}');
  assert.deepStrictEqual(hashUser, ['own = 1']);
  assert.strictEqual((await labels('${user.name?|}'))[0], (await labels('${"a"?|}'))[0]);
  const typed = (text) => providers.completion.provideCompletionItems(...cursor(text));
  const sequenceBuiltin = (await typed('${user.orders?|}')).find(({ sortText }) => sortText.startsWith('0_'));
  assert.strictEqual(sequenceBuiltin.detail, 'sequence built-in');
  const getOrders = (await typed('${user.|}')).find(({ label, insertText }) => label.label === 'getOrders' && insertText.value === 'getOrders($0)');
  assert.strictEqual(getOrders.command.command, 'editor.action.triggerParameterHints');
  assert((await providers.completion.resolveCompletionItem(getOrders)).documentation.value.includes('The Javadoc'));

  // Class names in the comment.
  const classNames = await providers.completion.provideCompletionItems(...cursor('<#-- @ftlvariable name="x" type="java.util.List<com.example.Us|" -->'));
  assert.deepStrictEqual(classNames.items.map(({ insertText }) => insertText), ['com.example.User']);

  // Hover, Go to Definition, and Signature Help.
  const hoverText = async (text) => ((await providers.hover.provideHover(...cursor(text))) || { contents: [{ value: undefined }] }).contents[0].value;
  assert((await hoverText('${user.na|me}')).startsWith('**property name**: `String`\n\n```java\npublic String getName()'));
  assert((await hoverText('${user.getOrd|ers(1)}')).includes('getOrders(int limit)'));
  assert((await hoverText('${us|er}')).includes('Type: `User`'));
  assert((await hoverText('<#list orders as or|der></#list>')).includes('Type: `Order`'));
  assert((await hoverText('<#list orders as order>${or|der}</#list>')).includes('Type: `Order`'));
  const definitionOf = async (text) => {
    const { uri: target, range } = await providers.definition.provideDefinition(...cursor(text));
    return `${target.path || target.fsPath}:${(range.start || range).line + 1}`;
  };
  assert.strictEqual(await definitionOf('${user.na|me}'), '/virtual/work/src/com/example/User.java:10');
  assert.strictEqual(await definitionOf('${user.address.ci|ty}'), '/virtual/work/src/com/example/Address.java:3');
  assert.strictEqual(await definitionOf('${user.i|d}'), '/virtual/work/src/com/example/base/Entity.java:4');
  assert.strictEqual(await definitionOf('${us|er.name}'), `${modelPath}:1`);
  assert.strictEqual(await definitionOf('<#-- @ftlvariable name="x" type="com.example.Or|der" -->'), '/virtual/work/src/com/example/Order.java:7');
  const help = await providers.signatureHelp.provideSignatureHelp(...cursor('${user.getOrders(1|)}'));
  assert.deepStrictEqual(help.signatures.map(({ label }) => label), ['getOrders(): List<Order>', 'getOrders(int limit): List<Order>']);

  // Problems.
  const unknownMember = (name, type) => [name, `"${name}" is not a property or method of ${type} (com.example.${type}).`];
  assert.deepStrictEqual(await messages([
    '${user.name} ${user.nmae} ${user.toString()} ${user.class} ${user.settings.anything} ${user.maybe??} ${user.missing.any}',
    '<#list orders as order>${order.total} ${order.secret}</#list> ${user.addresses.any.city} ${user.addresses.any.zip} ${user.name.any}'
  ].join('\n')), [unknownMember('nmae', 'User'), unknownMember('secret', 'Order'), unknownMember('zip', 'Address')]);
  assert.deepStrictEqual(await messages('<#-- @ftlvariable name="x" type="java.util.List<com.example.Usr>" -->'), [
    ['com.example.Usr', 'The Java class "com.example.Usr" was not found.']
  ]);
  settings.validateJavaMembers = false;
  assert.deepStrictEqual(await messages('${user.nmae}'), []);
  delete settings.validateJavaMembers;

  // <#assign user = user.x> reads the variable of the data model.
  assert.deepStrictEqual(await labels('<#assign user = user.|>'), members);
  assert.deepStrictEqual(await labels('<#assign user = user.address>${user.|}'), addressMembers);

  // The name in the comment leads to the uses, and Find All References works on both.
  const usesText = [
    '${user.name} ${"a ${user.id}"} ${other.user} user <#if user??></#if><@m user=user.name user />',
    '<#list orders as user>${user.total}</#list><#list user.orders as o>${o.total}</#list>',
    '<#macro m user>${user}</#macro>${orders?filter(user -> user.paid)?size}<@m ; user>${user}</@m>',
    '<#assign user = user.address>${user.city}'
  ].join('\n');
  const usesDocument = new Document(uri(modelPath), declarations + usesText);
  files.set(modelPath, usesDocument.text);
  onDidOpenDocument(usesDocument);
  const nameAt = (offset) => usesDocument.positionAt(offset);
  const commentName = nameAt(declarations.indexOf('"user"') + 2);
  const lines = (locations) => locations.map(({ uri: target, range }) => {
    assert.strictEqual(usesDocument.getText(range), 'user');
    return `${target.fsPath === modelPath ? '' : target.fsPath}${range.start.line - 1}:${range.start.character}`;
  });
  const uses = ['1:2', '1:20', '1:55', '1:77', '1:87', '2:50', '4:16'];
  assert.deepStrictEqual(lines(await providers.definition.provideDefinition(usesDocument, commentName)), uses);
  assert.deepStrictEqual(lines(await providers.references.provideReferences(usesDocument, commentName, {})), uses);
  assert.deepStrictEqual(lines(await providers.references.provideReferences(usesDocument, nameAt(declarations.length + 3), {})), uses);
  // The templates that include the comment use the variable too.
  const includingPath = '/virtual/work/pages/including.ftl';
  files.set(includingPath, '<#include "model.ftl">\n\n${user.name}');
  onDidOpenDocument(new Document(uri(includingPath), files.get(includingPath)));
  const everywhere = await providers.definition.provideDefinition(usesDocument, commentName);
  assert.deepStrictEqual(everywhere.map(({ uri: target }) => target.fsPath).filter((target) => target !== modelPath), []);
  files.set(modelPath, declarations);
  const declaring = new Document(uri(modelPath), declarations);
  onDidOpenDocument(declaring);
  assert.deepStrictEqual((await providers.definition.provideDefinition(declaring, commentName)).map(({ uri: target }) => target.fsPath), [includingPath]);
  files.delete(includingPath);

  // The quick fix for a name that is declared nowhere.
  const declare = async (text, name, head = '') => {
    await messages(text, head);
    const document = new Document(uri(modelPath), head + text);
    const reported = diagnosticEntries.get(modelPath).filter(({ range }) => document.getText(range) === name);
    const { start } = reported[0].range;
    const [action] = providers.codeActions.provideCodeActions(document, new Range(start, start), { diagnostics: reported });
    if (!action) return undefined;
    let result;
    vscode.window.activeTextEditor = {
      document,
      insertSnippet: async (snippet, position) => {
        const offset = document.offsetAt(position);
        result = document.text.slice(0, offset) + snippet.value + document.text.slice(offset);
      }
    };
    await registeredCommands[action.command.command](...action.command.arguments);
    vscode.window.activeTextEditor = undefined;
    return result;
  };
  const comment = (name, type) => `<#-- @ftlvariable name="${name}" type="${type}" -->`;
  assert.strictEqual(await declare('${user.name}', 'user'), `${comment('user', '${1:com.example.User}')}\n\${user.name}`);
  assert.strictEqual(await declare('${currentUser.name}', 'currentUser'), `${comment('currentUser', '${1:com.example.User}')}\n\${currentUser.name}`);
  assert((await declare('<#list orders as o></#list>', 'orders')).startsWith(comment('orders', 'java.util.List<${1:com.example.Order}>')));
  assert((await declare('${addresses?size}', 'addresses')).startsWith(comment('addresses', 'java.util.List<${1:com.example.Address}>')));
  assert((await declare('<#list user as o></#list>', 'user')).startsWith(comment('user', 'java.util.List<${1:com.example.User}>')));
  assert((await declare('<#list user as k, v></#list>', 'user')).startsWith(comment('user', '${1:com.example.User}')));
  const suggested = executedCommands.length;
  assert((await declare('${nothing}', 'nothing')).startsWith(comment('nothing', '${1:Nothing}')));
  assert.deepStrictEqual(executedCommands.slice(suggested), [['editor.action.triggerSuggest']]);
  assert.strictEqual(await declare('${total(1)}', 'total'), undefined);
  // It comes after the other declarations, or after the header of the template.
  assert.strictEqual(
    await declare('text ${kind}', 'kind', declarations),
    declarations.replace(/\n$/, `\n${comment('kind', '${1:com.example.Kind}')}\n`) + 'text ${kind}'
  );
  assert.strictEqual(await declare('<#ftl strip_text=true>\n${kind}', 'kind'), `<#ftl strip_text=true>\n${comment('kind', '${1:com.example.Kind}')}\n\${kind}`);
  assert.strictEqual(
    await declare('[#if kind??][/#if]', 'kind'),
    '[#-- @ftlvariable name="kind" type="${1:com.example.Kind}" --]\n[#if kind??][/#if]'
  );
  // Classes of the same name in several packages are offered as a choice.
  java.files.set('/virtual/work/src/com/example/other/Kind.java', 'package com.example.other;\n\npublic class Kind {\n}\n');
  assert((await declare('${kind}', 'kind')).startsWith(comment('kind', '${1|com.example.Kind,com.example.other.Kind|}')));
  java.files.delete('/virtual/work/src/com/example/other/Kind.java');

  // An empty name stands for the root of the data model.
  const root = '<#-- @ftlvariable name="" type="com.example.User" -->\n';
  assert.deepStrictEqual((await messages('${name} ${address.city} ${nmae} ${address.zip} ${getOrders(1)[0].total}', root)).map(([name]) => name), ['zip', 'nmae']);
  assert((await labels('${na|}', root)).includes('name: String'));
  assert.deepStrictEqual(await labels('${address.|}', root), addressMembers);

  // Declarations for one template, and for all of them.
  const implicitUri = uri('/virtual/work/freemarker_implicit.ftl');
  files.set(implicitUri.fsPath, [
    '<#-- @implicitly included -->',
    '<#-- @ftlvariable name="shared" type="com.example.Order" -->',
    '<#-- @ftlvariable name="here" type="com.example.Order" file="pages/model.ftl" -->',
    '<#-- @ftlvariable name="elsewhere" type="com.example.Order" file="pages/other.ftl" -->'
  ].join('\n'));
  onDidOpenDocument(new Document(implicitUri, files.get(implicitUri.fsPath)));
  assert.deepStrictEqual((await messages('${shared.total} ${here.total} ${elsewhere.total}', '')).map(([name]) => name), ['elsewhere']);
  assert.deepStrictEqual(await labels('${shared.|}', ''), orderMembers);

  // Square bracket tags.
  const square = '[#-- @ftlvariable name="orders" type="java.util.List<com.example.Order>" --]\n';
  assert.deepStrictEqual(await labels('[#list orders as order]${order.|}[/#list]', square), orderMembers);
  assert.deepStrictEqual(await labels('[#if orders?filter(o -> o.|)?has_content]', square), orderMembers);
  files.delete(implicitUri.fsPath);
  files.delete(modelPath);

  for (const subscription of subscriptions) if (subscription && subscription.dispose) subscription.dispose();
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});