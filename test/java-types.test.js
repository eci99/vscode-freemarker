const assert = require('assert');
const { beanProperty, classHeader, formatType, maskJava, parseMethod, parseType, typeNames } = require('../java-types');

// Types as they are written in a comment or in Java.
const written = (text) => formatType(parseType(text));
assert.strictEqual(written('com.example.User'), 'User');
assert.strictEqual(written('java.util.Map<java.lang.String, java.util.List<com.example.Order>>'), 'Map<String, List<Order>>');
assert.strictEqual(written('int[][]'), 'int[][]');
assert.strictEqual(written('String...'), 'String[]');
assert.strictEqual(written('List<? extends Order>'), 'List<? extends Order>');
assert.strictEqual(written('List<?>'), 'List<?>');
assert.strictEqual(written('@Nullable String'), 'String');
assert.strictEqual(written('Map.Entry<K, V>'), 'Map.Entry<K, V>');
assert.strictEqual(parseType(''), undefined);
assert.strictEqual(parseType('List<'), undefined);
assert.strictEqual(parseType('a b'), undefined);

const entry = parseType('  Map.Entry<K, Order>', 10);
assert.strictEqual(entry.name, 'Map.Entry');
// The offset is that of the last part of the name, where the Java extension is asked for it.
assert.strictEqual(entry.offset, 16);
assert.deepStrictEqual(entry.args.map(({ name, offset }) => [name, offset]), [['K', 22], ['Order', 25]]);

const named = 'java.util.Map<int[], ? extends com.example.Order>';
assert.deepStrictEqual(typeNames(parseType(named, 5)).map(({ name, start, end }) => [name, named.slice(start - 5, end - 5)]), [
  ['java.util.Map', 'java.util.Map'], ['com.example.Order', 'com.example.Order']
]);

// Comments and strings are blanked, and every other character keeps its offset.
const masked = maskJava('/** {@code a} */ @A("x{") char c = \'"\'; // }\nint b;');
assert.strictEqual(masked.length, '/** {@code a} */ @A("x{") char c = \'"\'; // }\nint b;'.length);
assert(!/[{}]/.test(masked));
assert(masked.endsWith('\nint b;'));
assert(!maskJava('"""\n a " { \n""" x').includes('{'));

const method = (text, name) => parseMethod(maskJava(text), 0, text.indexOf(`${name}(`), name.length);
const orders = method('/** A { */ @Deprecated @JsonProperty(value = "a", b = {1}) public List<Order> getOrders(final int limit, @A("x") String... names) { return null; }', 'getOrders');
assert.strictEqual(orders.isPublic, true);
assert.strictEqual(orders.isStatic, false);
assert.strictEqual(formatType(orders.type), 'List<Order>');
assert.deepStrictEqual(orders.params.map(({ name, type, varargs }) => [name, formatType(type), varargs]), [
  ['limit', 'int', false], ['names', 'String[]', true]
]);
const generic = method('public static <T extends Comparable<T>, K> Map<K, T> index(List<T> all);', 'index');
assert.strictEqual(generic.isStatic, true);
assert.deepStrictEqual(generic.typeParams.map(({ name }) => name), ['T', 'K']);
assert.strictEqual(formatType(generic.type), 'Map<K, T>');
assert.strictEqual(method('String hidden() {}', 'hidden').isPublic, false);
assert.strictEqual(method('default boolean isOpen() {}', 'isOpen').isPublic, false);
assert.strictEqual(method('public void run();', 'run').type.name, 'void');

const header = (text, name) => classHeader(maskJava(text), 0, text.indexOf(` ${name}`) + 1, name.length);
const user = header('@Data public class User<T extends Base & Other, K> extends Entity<Long> implements Comparable<User>, java.io.Serializable {', 'User');
assert.strictEqual(user.keyword, 'class');
assert.deepStrictEqual(user.annotations, ['Data']);
assert.deepStrictEqual(user.typeParams.map(({ name, bound }) => [name, bound && formatType(bound)]), [['T', 'Base'], ['K', undefined]]);
assert.deepStrictEqual(user.supers.map((type) => formatType(type)), ['Entity<Long>', 'Comparable<User>', 'Serializable']);
const record = header('public record Address(String street, List<String> lines) implements Printable {}', 'Address');
assert.strictEqual(record.keyword, 'record');
assert.deepStrictEqual(record.components.map(({ name, type }) => [name, formatType(type)]), [['street', 'String'], ['lines', 'List<String>']]);
assert.deepStrictEqual(record.supers.map((type) => formatType(type)), ['Printable']);
assert.deepStrictEqual(header('sealed interface Shape extends A, B permits C, D {', 'Shape').supers.map((type) => formatType(type)), ['A', 'B']);

// The names FreeMarker gives to getters.
assert.strictEqual(beanProperty('getName', 'String'), 'name');
assert.strictEqual(beanProperty('getURL', 'URL'), 'URL');
assert.strictEqual(beanProperty('getX', 'int'), 'x');
assert.strictEqual(beanProperty('isActive', 'boolean'), 'active');
assert.strictEqual(beanProperty('isActive', 'Boolean'), undefined);
assert.strictEqual(beanProperty('get', 'String'), undefined);
assert.strictEqual(beanProperty('getaway', 'String'), 'away');
assert.strictEqual(beanProperty('getNothing', 'void'), undefined);
assert.strictEqual(beanProperty('name', 'String'), undefined);

console.log('Java type tests passed.');
