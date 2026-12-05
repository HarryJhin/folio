import { EditorView, WidgetType } from '@codemirror/view';
import i18next from 'i18next';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { EXIT, visit } from 'unist-util-visit';
import { configureCodeCopyButton, copyCodeBlock } from '../markdown/codeBlocks';

const parser = unified().use(remarkParse);

export class CodeCopyWidget extends WidgetType {
  constructor(private readonly language: string) {
    super();
  }

  eq(other: CodeCopyWidget): boolean {
    return this.language === other.language;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    const t = i18next.getFixedT(this.language, 'markdown');
    configureCodeCopyButton(button, { copy: t('code.copy'), copied: t('code.copied') });
    button.addEventListener('click', () => {
      const line = view.state.doc.lineAt(view.posAtDOM(button)).number;
      visit(parser.parse(view.state.doc.toString()), 'code', (node) => {
        if (node.position?.start.line !== line) return;
        void copyCodeBlock(button, node.value);
        return EXIT;
      });
    });
    return button;
  }
}
