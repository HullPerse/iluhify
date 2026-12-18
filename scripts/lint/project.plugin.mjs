const rules = {
  'no-smart-punctuation': {
    create(context) {
      function check(node, text) {
        const match = typeof text === 'string' && text.match(/[«»“”‘’—]/u);
        if (match) {
          context.report({ node, message: `Replace typographic punctuation (${match[0]}).` });
        }
      }

      return {
        Literal: (node) => check(node, node.value),
        TemplateElement: (node) => check(node, node.value.cooked ?? node.value.raw),
        JSXText: (node) => check(node, node.value),
      };
    },
  },
  'prefer-attempt': {
    create(context) {
      return {
        TryStatement(node) {
          if (node.handler)
            context.report({
              node: node.handler,
              message: 'Use attempt or attemptSync for error handling.',
            });
        },
      };
    },
  },
  'no-const-assertion': {
    create(context) {
      function report(node) {
        const type = node.typeAnnotation;
        if (type.type !== 'TSTypeReference' || type.typeName.name !== 'const') return;
        context.report({
          node,
          message: 'Use a type annotation or satisfies instead of a const assertion.',
        });
      }

      return { TSAsExpression: report, TSTypeAssertion: report };
    },
  },
};

export default { meta: { name: 'project' }, rules };
