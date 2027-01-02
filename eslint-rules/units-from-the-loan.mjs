// A command has no way to the units but the ones it is handed (VW-1301).
//
// A command that kept some other state could not tell that its loan is over, and would write on.
// So where a command is built, nothing else may be in reach:
//
// - a function that builds a command takes no parameters, and is in no class;
// - the body given to `runLent` or `runCounted` cannot see the state given beside it;
// - only the runner binds units to a loan, and only the capture file captures tools;
// - no variable of a whole module can be set, so none can hold a state.

const BUILDER = 'controlCommand';
const RUNNERS = new Set(['runLent', 'runCounted']);

/** Each of these gives a way to the units, and the one file that may use it. */
const ONLY_IN = new Map([
  ['borrow', 'run-command.ts'],
  ['onLoan', 'run-command.ts'],
  ['bindUnits', 'run-command.ts'],
  ['captureTools', 'capture-device-handlers.ts'],
  ['captureDeviceHandlers', 'capture-device-handlers.ts'],
]);

const isPropertyName = (node, { parent } = node) =>
  (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
  (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand);

/** Every variable named in `node`, and `this` if it is used. */
function namesIn(node, visitorKeys) {
  const names = new Set();
  const visit = (one) => {
    if (one.type === 'ThisExpression') names.add('this');
    if (one.type === 'Identifier' && !isPropertyName(one)) names.add(one.name);
    for (const key of visitorKeys[one.type] ?? []) {
      if (key === 'typeAnnotation' || key === 'returnType') continue;
      for (const child of [one[key]].flat()) if (child) visit(child);
    }
  };
  visit(node);
  return names;
}

function variableNamed(scope, name) {
  for (let at = scope; at !== null; at = at.upper) {
    const found = at.set.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

const isOfModule = (variable) => ['module', 'global'].includes(variable?.scope.type);

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: "Let a command reach the units only through its own loan's (VW-1301)." },
    schema: [],
    messages: {
      builder:
        'A function that builds a command takes no parameters and is in no class (VW-1301). Use the `units` that `run` is handed.',
      outerState:
        'This body can see `{{name}}`, which does not know that the loan is over (VW-1301). Use the `units` it is handed.',
      localBody:
        'Write the body here, or make it in a function of the module, so that it can be checked (VW-1301).',
      onlyIn: '`{{name}}` gives a way to the units, so only {{file}} may use it (VW-1301).',
      moduleVariable: 'A variable of the module could hold a state (VW-1301). Use `const`.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const { visitorKeys } = sourceCode;

    function checkBuilder(node) {
      const around = sourceCode.getAncestors(node);
      const takesAny = around.some(({ params }) => (params?.length ?? 0) > 0);
      if (!takesAny && !around.some(({ type }) => type === 'ClassBody')) return;
      context.report({ node, messageId: 'builder' });
    }

    function checkBody(node) {
      const [state, , body] = node.arguments;
      if (state === undefined || body === undefined) return;
      const isInline = ['ArrowFunctionExpression', 'FunctionExpression'].includes(body.type);
      const maker = body.type === 'CallExpression' ? body.callee : body;
      const isMade =
        maker.type === 'Identifier' &&
        isOfModule(variableNamed(sourceCode.getScope(node), maker.name));
      if (!isInline && !isMade) return context.report({ node: body, messageId: 'localBody' });
      const inBody = namesIn(body, visitorKeys);
      const name = [...namesIn(state, visitorKeys)].find((one) => inBody.has(one));
      if (name !== undefined)
        context.report({ node: body, messageId: 'outerState', data: { name } });
    }

    function checkName(node, name) {
      const file = ONLY_IN.get(name);
      if (file === undefined || context.filename.endsWith(`/control/${file}`)) return;
      context.report({ node, messageId: 'onlyIn', data: { name, file } });
    }

    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier') return;
        if (node.callee.name === BUILDER) checkBuilder(node);
        if (RUNNERS.has(node.callee.name)) checkBody(node);
      },
      // Under another name neither check would see the call.
      Identifier(node) {
        if (!RUNNERS.has(node.name) && node.name !== BUILDER) return;
        const { parent } = node;
        const isCall = parent.type === 'CallExpression' && parent.callee === node;
        const isOwn = parent.type === 'FunctionDeclaration' || parent.type === 'ImportSpecifier';
        if (!isCall && !isOwn) context.report({ node, messageId: 'localBody' });
      },
      ImportSpecifier(node) {
        checkName(node, node.imported.name);
        const isGuarded = RUNNERS.has(node.imported.name) || node.imported.name === BUILDER;
        if (isGuarded && node.local.name !== node.imported.name) {
          context.report({ node, messageId: 'localBody' });
        }
      },
      MemberExpression(node) {
        if (!node.computed) checkName(node, node.property.name);
      },
      'Program > VariableDeclaration, Program > ExportNamedDeclaration > VariableDeclaration'(
        node,
      ) {
        if (node.kind !== 'const') context.report({ node, messageId: 'moduleVariable' });
      },
    };
  },
};

export default { rules: { 'units-from-the-loan': rule } };
