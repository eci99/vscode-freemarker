// Answers the commands that the extension sends to the Java extension, for a few small classes.
// The answers have the form of those of redhat.java 1.59. Every member is on a line of its own.

const sources = {
  '/virtual/work/src/com/example/User.java': `package com.example;

import com.example.base.Entity;
import java.util.List;
import java.util.Map;

/** A user { of the shop }. */
public class User extends Entity<Long> implements Printable {
    private String name;
    public String getName() { return name; }
    public Address getAddress() { return address; }
    public boolean isActive() { return true; }
    public Boolean isLocked() { return true; }
    public List<Order> getOrders(int limit) { return null; }
    public List<Order> getOrders() { return null; }
    public Map<String, Address> getAddresses() { return null; }
    public Page<Order> getPage() { return null; }
    public Order[] getRecent() { return null; }
    public Settings getSettings() { return null; }
    public Kind getKind() { return null; }
    public Missing getMissing() { return null; }
    public Order find(String key) { return null; }
    public Address find(int key) { return null; }
    public void run() { }
    String hidden() { return ""; }
}
`,
  '/virtual/work/src/com/example/Address.java': `package com.example;

public record Address(String street, String city) {
    public String oneLine() { return street + ", " + city; }
}
`,
  '/virtual/work/src/com/example/Order.java': `package com.example;

import java.math.BigDecimal;
import lombok.Data;

@Data
public class Order {
    private static int count;
    private BigDecimal total;
    private boolean isPaid;
    @Getter(AccessLevel.NONE) private String secret;
    private Address shipTo;
}
`,
  '/virtual/work/src/com/example/Page.java': `package com.example;

import java.util.List;

public interface Page<T> {
    List<T> getContent();
    T first();
    static Page<String> empty() { return null; }
}
`,
  '/virtual/work/src/com/example/Printable.java': `package com.example;

public interface Printable {
    default String print() { return ""; }
}
`,
  '/virtual/work/src/com/example/Settings.java': `package com.example;

public class Settings {
    public String get(String key) { return null; }
}
`,
  '/virtual/work/src/com/example/Kind.java': `package com.example;

public enum Kind {
}
`,
  '/virtual/work/src/com/example/Broken.java': `package com.example;

public class Broken extends Nowhere {
    public String getName() { return null; }
}
`,
  '/virtual/work/src/com/example/base/Entity.java': `package com.example.base;

public abstract class Entity<K> {
    public K getId() { return null; }
}
`,
  'jdt:/java.base/java.util/List.java': `package java.util;

public interface List<E> extends Collection<E> {
    int size();
}
`,
  'jdt:/java.base/java.util/Collection.java': `package java.util;

public interface Collection<E> {
    int size();
}
`,
  'jdt:/java.base/java.util/Map.java': `package java.util;

public interface Map<K, V> {
    int size();
}
`,
  'jdt:/java.base/java.lang/Enum.java': `package java.lang;

public abstract class Enum<E extends Enum<E>> {
    public final String name() { return null; }
    public final int ordinal() { return 0; }
}
`,
  'jdt:/java.base/java.lang/String.java': 'package java.lang;\n\npublic final class String {\n}\n',
  'jdt:/java.base/java.lang/Long.java': 'package java.lang;\n\npublic final class Long {\n}\n',
  'jdt:/java.base/java.lang/Boolean.java': 'package java.lang;\n\npublic final class Boolean {\n}\n',
  'jdt:/java.base/java.math/BigDecimal.java': 'package java.math;\n\npublic class BigDecimal {\n}\n'
};

const SymbolKind = { File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12 };

// `Position`, `Range`, and `Document` are those of the stand-in for vscode.
function createFakeJava({ Position, Range, Document }) {
  const files = new Map(Object.entries(sources));
  const calls = [];
  // Files with unsaved changes, whose classes are not found by their names.
  const unsaved = new Set();
  const uriOf = (key) => {
    const jdt = key.startsWith('jdt:');
    const path = jdt ? key.slice(4) : key;
    return { scheme: jdt ? 'jdt' : 'file', path, fsPath: path, toString: () => key };
  };
  const open = (uri) => new Document(uri, files.get(uri.toString()));
  const classOf = (key) => {
    const text = files.get(key);
    const match = /^public (?:\w+ )*?(class|interface|enum|record) (\w+)(<.*>)?(?=[ (])/m.exec(text);
    const name = match[2];
    const packageName = /^package ([\w.]+);/.exec(text)[1];
    return { key, text, name, packageName, keyword: match[1], fqn: `${packageName}.${name}`, start: match.index, nameOffset: match.index + match[0].indexOf(` ${name}`) + 1 };
  };
  const range = (uri, start, end) => {
    const document = open(uri);
    const from = document.positionAt(start);
    const to = document.positionAt(end);
    return new Range(new Position(from.line, from.character), new Position(to.line, to.character));
  };

  const documentSymbols = (uri) => {
    if (!files.has(uri.toString())) return undefined;
    const { text, name, keyword, packageName, start, nameOffset } = classOf(uri.toString());
    const annotation = /(?:@\w+\n)+$/.exec(text.slice(0, start));
    const children = [];
    let offset = 0;
    for (const line of text.split('\n')) {
      const member = /^ {4}(?:.* )?(\w+)(\((.*?)\).*| ?;)$/.exec(line.replace(/@Getter\([^)]*\)/, (found) => found.replace(/[()]/g, '_')));
      if (member) {
        const at = offset + line.indexOf(`${member[1]}${member[2][0]}`);
        const types = member[3] === undefined ? '' : `(${member[3].split(', ').map((part) => part.replace(/ \w+$/, '')).join(', ')})`;
        children.push({
          name: `${member[1]}${types}`, detail: '', kind: member[3] === undefined ? SymbolKind.Field : SymbolKind.Method, children: [],
          range: range(uri, offset + 4, offset + line.length), selectionRange: range(uri, at, at + member[1].length)
        });
      }
      offset += line.length + 1;
    }
    return [
      { name: packageName, kind: SymbolKind.Package, range: range(uri, 0, 0), selectionRange: range(uri, 0, 0), children: [] },
      {
        name: `${name}${/^<[^(]*?>(?=[ (])/.exec(text.slice(nameOffset + name.length)) || ''}`,
        detail: '',
        kind: { interface: SymbolKind.Interface, enum: SymbolKind.Enum }[keyword] || SymbolKind.Class,
        range: range(uri, start - (annotation ? annotation[0].length : 0), text.length - 1),
        selectionRange: range(uri, nameOffset, nameOffset + name.length),
        children
      }
    ];
  };

  const locationOf = ({ key, nameOffset, name }) => ({ uri: uriOf(key), range: range(uriOf(key), nameOffset, nameOffset + name.length) });
  const definition = (uri, position) => {
    const document = open(uri);
    const offset = document.offsetAt(position);
    const word = /^\w+/.exec(document.text.slice(offset))[0];
    const imported = new RegExp(`^import ([\\w.]+\\.${word});`, 'm').exec(document.text);
    const here = classOf(uri.toString()).packageName;
    const found = [...files.keys()].map(classOf)
      .find(({ fqn }) => [imported && imported[1], `${here}.${word}`, `java.lang.${word}`].includes(fqn));
    return found ? [locationOf(found)] : [];
  };
  const workspaceSymbols = (query) => [
    // Other extensions answer too.
    { name: query, containerName: '', kind: SymbolKind.Function, location: { uri: uriOf('/virtual/work/a.ftl'), range: new Range(0, 0, 0, 1) } },
    ...[...files.keys()].filter((key) => !unsaved.has(key)).map(classOf)
      .filter(({ fqn, name }) => fqn.includes(query.replace('*', '')) || name.startsWith(query))
      .map((found) => ({
        name: found.fqn,
        containerName: found.packageName,
        kind: found.keyword === 'interface' ? SymbolKind.Interface : SymbolKind.Class,
        location: locationOf(found)
      }))
  ];
  const hover = (uri, position) => {
    const line = open(uri).text.split('\n')[position.line].trim();
    return [{ contents: [
      { value: `\n\`\`\`java\n${line}\n\`\`\`\n` },
      { value: '[Go to Super Implementation](command:java.x?%5B%22a%22%5D "Go to \'x\'")\n\nThe Javadoc with a [link](command:java.open?%5B%5D).' },
      { value: 'Source: *[demo](file:///demo)*' }
    ] }];
  };

  return {
    SymbolKind,
    files,
    calls,
    unsaved,
    uriOf,
    open,
    executeCommand: async (command, ...args) => {
      calls.push(command);
      return {
        'vscode.executeWorkspaceSymbolProvider': workspaceSymbols,
        'vscode.executeDocumentSymbolProvider': documentSymbols,
        'vscode.executeDefinitionProvider': definition,
        'vscode.executeHoverProvider': hover
      }[command](...args);
    }
  };
}

// The same classes, with answers in the form of those of oracle.oracle-java 27.0. The sources of
// java.util.List and of org.lib.Box are not installed.
function createFakeOracle(parts) {
  const java = createFakeJava(parts);
  const { SymbolKind, files } = java;
  const state = { serverRuns: false, indexed: false };
  const makeUri = ({ scheme, path, query = '', fragment = '' }) => ({
    scheme, path, query, fragment, fsPath: path,
    with: (change) => makeUri({ scheme, path, query, fragment, ...change }),
    toString: () => (scheme === 'file' && !query ? path : `${scheme}:${path}${query && `?${query}#${fragment}`}`)
  });
  const parse = (text) => {
    const [, scheme, path] = /^(\w+):(.*)$/.exec(text);
    return makeUri({ scheme, path });
  };
  for (const key of [...files.keys()].filter((name) => name.startsWith('jdt:'))) {
    const [, module, packageName, file] = /^jdt:\/([^/]+)\/([^/]+)\/(.+)$/.exec(key);
    const text = files.get(key);
    files.delete(key);
    if (file !== 'List.java') files.set(`jar:file:/jdk/lib/src.zip!/${module}/${packageName.replace(/\./g, '/')}/${file}`, text);
  }
  const uriOf = (key) => (key.startsWith('jar:') ? parse(key) : makeUri({ scheme: 'file', path: key }));
  const start = new parts.Range(new parts.Position(0, 0), new parts.Position(0, 0));
  const classes = () => [
    ...[...files.keys()].map((key) => {
      const [, name] = /\/(\w+)\.java$/.exec(key);
      const packageName = /^package ([\w.]+);/.exec(files.get(key))[1];
      const uri = key.startsWith('jar:')
        ? { scheme: 'nbjrt', path: 'file:/jdk!/modules/java.base/' }
        : { scheme: 'file', path: '/virtual/work/src/' };
      return { name, packageName, uri };
    }),
    { name: 'List', packageName: 'java.util', uri: { scheme: 'nbjrt', path: 'file:/jdk!/modules/java.base/' } },
    { name: 'Box', packageName: 'org.lib', uri: { scheme: 'jar', path: 'file:/lib/box.jar!/' } }
  ];
  const answers = {
    'vscode.executeWorkspaceSymbolProvider': (query) => (!state.indexed ? [] : classes()
      .filter(({ name, packageName }) => `${packageName}.${name}`.includes(query.replace('*', '')))
      .map(({ name, packageName, uri }) => ({
        name,
        containerName: packageName,
        kind: SymbolKind.Class,
        location: { uri: makeUri({ ...uri, query: 'CLASS', fragment: `${packageName}.${name}` }), range: start }
      }))),
    'vscode.executeDocumentSymbolProvider': async (uri) => {
      const symbols = await java.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      return symbols && symbols.map((symbol) => (symbol.kind === SymbolKind.Package
        ? { ...symbol, name: symbol.name.split('.').pop() } : symbol));
    },
    'vscode.executeDefinitionProvider': async (uri, position) => (await java.executeCommand('vscode.executeDefinitionProvider', uri, position))
      .map((location) => ({ ...location, uri: uriOf(location.uri.toString()) })),
    'vscode.executeHoverProvider': (uri, position) => {
      const line = java.open(uri).text.split('\n')[position.line].trim();
      return [{ contents: [{ value: `**com.\u200bexample.\u200bUser**\n\n\`\`\`\n${line}\n\`\`\`\n\nThe Javadoc.` }] }];
    },
    'jdk.resolve.stacktrace.location': (base, line, file) => {
      const path = line.replace(/\.x$/, '').split('.').slice(0, -1).concat(file).join('/');
      return [...files.keys()].find((key) => key.startsWith('jar:') && key.endsWith(`/${path}`)) || null;
    }
  };
  return {
    ...java,
    state,
    uriOf,
    parse,
    getCommands: async () => (state.serverRuns ? ['jdk.resolve.stacktrace.location'] : []),
    findFiles: async () => [...files.keys()].filter((key) => key.startsWith('/')).map(uriOf),
    openTextDocument: async (uri) => {
      if (!files.has(uri.toString())) throw new Error(`cannot open ${uri}`);
      return java.open(uri);
    },
    executeCommand: async (command, ...args) => answers[command](...args)
  };
}

module.exports = { createFakeJava, createFakeOracle };
