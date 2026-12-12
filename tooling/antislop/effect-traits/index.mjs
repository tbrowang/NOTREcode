/*
 * Effect UI rules ported from effect-traits, `oxlint/effect-ui/` (rule id kept identical):
 *   - render-optional-children-with-and
 * Source: https://github.com/devinjameson/effect-traits/blob/b85cebc/oxlint/effect-ui/render-optional-children-with-and.ts
 *         https://github.com/devinjameson/effect-traits/blob/b85cebc/oxlint/effect-ui/render-optional-children-with-and.md
 *         (helpers: oxlint/source.ts at the same commit)
 * License: effect-traits is `private: true`, unpublished and ships no LICENSE file; it is the same author's research
 * repo, ported here with the owner's direction. Keep this provenance when editing the rule.
 * Adaptations: TypeScript plugin module -> the repo's .mjs js-plugin shape (no build step), comments point at the trait
 * instead of the upstream URL; the fix keeps a looser-binding child in parentheses (upstream's turned `a ? null : b ? x :
 * y` into `!a && b ? x : y`, another meaning) and writes a negated equality as its opposite operator. The other 8 upstream rules are not copied.
 * Behaviour: a ternary with exactly one empty branch (`null`, `undefined`, `false`) that is a view child — an argument
 * of `.children(…)` (directly or in an array) or the result of a `view`/`fragment` function. Effect UI renders false,
 * null and undefined as nothing, so `condition && child` says "show this when" with no empty branch to skip past.
 */

const memberName = node => {
  if (node?.type !== 'MemberExpression' || node.computed) return undefined
  return node.property.type === 'Identifier' ? node.property.name : undefined
}

const propertyKey = node => {
  if (node.type !== 'Property' || node.computed) return undefined
  if (node.key.type === 'Identifier') return node.key.name
  return node.key.type === 'Literal' && typeof node.key.value === 'string' ? node.key.value : undefined
}

const isFunction = node =>
  node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'FunctionDeclaration'

const isNothing = node =>
  (node.type === 'Literal' && (node.value === null || node.value === false) && node.raw !== '0') ||
  (node.type === 'Identifier' && node.name === 'undefined')

const isChildrenArgument = node => {
  const parent = node.parent
  if (parent?.type === 'ArrayExpression') return isChildrenArgument(parent)
  return (
    parent?.type === 'CallExpression' &&
    parent.arguments.includes(node) &&
    memberName(parent.callee) === 'children'
  )
}

const isViewFunction = fn => {
  const parent = fn.parent
  if (parent?.type === 'Property' && parent.value === fn) return propertyKey(parent) === 'view'
  return parent?.type === 'CallExpression' && ['view', 'fragment'].includes(memberName(parent.callee) ?? '')
}

const enclosingFunction = node => {
  for (let current = node.parent; current !== null && current !== undefined; current = current.parent) {
    if (isFunction(current)) return current
  }
  return undefined
}

const isViewResult = node => {
  const parent = node.parent
  if (parent === null || parent === undefined) return false
  if (parent.type === 'ArrowFunctionExpression' && parent.body === node) return isViewFunction(parent)
  if (parent.type !== 'ReturnStatement') return false
  const fn = enclosingFunction(parent)
  return fn !== undefined && isViewFunction(fn)
}

const precedenceSafe = new Set([
  'Identifier',
  'CallExpression',
  'ChainExpression',
  'MemberExpression',
  'MetaProperty',
  'NewExpression',
  'ParenthesizedExpression',
  'ThisExpression',
  'UnaryExpression',
])

/** `a === b` negated reads `a !== b`, which TypeScript narrows the same way. */
const flippedOperator = { '===': '!==', '!==': '===', '==': '!=', '!=': '==' }

const bindsLooserThanAnd = node =>
  node.type === 'ConditionalExpression' ||
  node.type === 'AssignmentExpression' ||
  node.type === 'SequenceExpression' ||
  node.type === 'ArrowFunctionExpression' ||
  node.type === 'YieldExpression' ||
  (node.type === 'LogicalExpression' && node.operator !== '&&')

const renderOptionalChildrenWithAnd = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: 'Render an optional child with `condition && child` (render-optional-children-with-and).',
    },
  },
  create: context => ({
    ConditionalExpression: node => {
      const emptyConsequent = isNothing(node.consequent)
      if (emptyConsequent === isNothing(node.alternate)) return
      if (!isChildrenArgument(node) && !isViewResult(node)) return
      const sourceCode = context.sourceCode
      const negated = emptyConsequent
      const testText = sourceCode.getText(node.test)
      const readable = precedenceSafe.has(node.test.type)
      const flipped = negated && node.test.type === 'BinaryExpression' ? flippedOperator[node.test.operator] : undefined
      const negatedText =
        flipped === undefined
          ? (readable ? `!${testText}` : `!(${testText})`)
          : `${sourceCode.getText(node.test.left)} ${flipped} ${sourceCode.getText(node.test.right)}`
      const condition = negated ? negatedText : (readable || node.test.type === 'BinaryExpression' ? testText : `(${testText})`)
      const kept = negated ? node.alternate : node.consequent
      // A child that binds looser than `&&` (another ternary, `||`, `??`, an assignment) keeps its own parentheses, or
      // `a ? null : b ? x : y` would read as `(!a && b) ? x : y`.
      const keptText = sourceCode.getText(kept)
      const child = bindsLooserThanAnd(kept) ? `(${keptText})` : keptText
      const carriesComment = sourceCode
        .getAllComments()
        .some(comment => comment.start >= node.start && comment.end <= node.end && !(comment.start >= kept.start && comment.end <= kept.end))
      context.report({
        node,
        message: emptyConsequent
          ? 'Write `!condition && child` instead of a ternary with an empty branch (render-optional-children-with-and).'
          : 'Write `condition && child` instead of a ternary with an empty branch (render-optional-children-with-and).',
        ...(carriesComment ? {} : { fix: fixer => fixer.replaceText(node, `${condition} && ${child}`) }),
      })
    },
  }),
}

const plugin = {
  meta: { name: 'effect-traits-ui' },
  rules: {
    'render-optional-children-with-and': renderOptionalChildrenWithAnd,
  },
}

export default plugin
