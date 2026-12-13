const assert = require('assert');
const { chainBefore, chainOf, expressionStart } = require('../expression-types');

// The steps of an expression, written out again.
const show = (steps) => steps && steps.map((step) =>
  `${{ name: '', member: '.', builtin: '?', index: '[]', group: '()' }[step.kind]}${step.name || ''}${step.call ? `(${step.call.args})` : ''}`).join(' ');
const chain = (text) => show(chainOf(text));

assert.strictEqual(chain('user'), 'user');
assert.strictEqual(chain(' user.address . city '), 'user .address .city');
assert.strictEqual(chain('user.getOrders(3, "a,)")[0].total'), 'user .getOrders(2) [] .total');
assert.strictEqual(chain('user.getOrders().size()'), 'user .getOrders(0) .size(0)');
assert.strictEqual(chain('user.orders?sort_by("total")?first'), 'user .orders ?sort_by(1) ?first');
assert.strictEqual(chain('(user.address)!'), '()');
assert.strictEqual(chain('(a.b).c["d"]'), '() .c []');
assert.strictEqual(chain('user.name!"x"'), 'user .name');
assert.strictEqual(chain('user.orders![]'), 'user .orders');
for (const other of ['a + b.c', '"text"', '[1, 2]', '1.5', 'a == b', 'a!b.c', '.now', '-a', '', 'a..b', 'a??']) {
  assert.strictEqual(chain(other), undefined, other);
}

// The expression that ends at the cursor, whatever is before it.
const before = (text) => {
  const offset = text.indexOf('|');
  return show((chainBefore(text.replace('|', ''), offset) || {}).steps);
};
assert.strictEqual(before('${a + user.address|.city}'), 'user .address');
assert.strictEqual(before('<#if x == "${a}" && user.orders[0]|.b>'), 'user .orders []');
assert.strictEqual(before('<@card title="${user.name|}" />'), 'user .name');
assert.strictEqual(before('<#list user.orders|'), 'user .orders');
assert.strictEqual(before('${1..user|}'), 'user');
assert.strictEqual(before('${f(user|.x)}'), 'user');

// Outside of an expression there is nothing before the offset.
assert.strictEqual(expressionStart('<#if a -> b>text', 14), 14);
assert.strictEqual(expressionStart('${a} text', 7), 7);
assert.strictEqual(expressionStart('text', 2), 2);
assert.strictEqual(expressionStart('${ab}', 4), 2);

console.log('Expression type tests passed.');
