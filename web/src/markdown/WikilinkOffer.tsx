import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { PageMeta } from '@shared/contracts';
import { wikilinkCreateTarget } from './wikilinks';

export type CreateWikilinkPage = (input: { parentPath: string; title: string; fileStem: string }) => Promise<Pick<PageMeta, 'id' | 'space'>>;

interface Props {
  name: string;
  pagePath: string;
  createPage?: CreateWikilinkPage;
  close: () => void;
  showHint: (message: string) => void;
}

export function WikilinkOffer({ name, pagePath, createPage, close, showHint }: Props) {
  const { t } = useTranslation('markdown');
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const target = createPage ? wikilinkCreateTarget(pagePath, name) : null;

  async function create() {
    if (!target || !createPage) return;
    setCreating(true);
    try {
      const page = await createPage({ parentPath: target.parentPath, title: target.stem, fileStem: target.stem });
      close();
      navigate(`/s/${encodeURIComponent(page.space)}/p/${encodeURIComponent(page.id)}`);
    } catch {
      close();
      showHint(t('wikilink.createFailed'));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="folio-offer" role="status">
      <span>{t('wikilink.notFound', { name })}</span>
      {target && <button type="button" disabled={creating} onClick={() => void create()}>
        {creating ? t('wikilink.creating') : t('wikilink.create', { name: target.stem })}
      </button>}
      <button type="button" className="folio-offer__close" aria-label={t('image.close')} onClick={close}>×</button>
    </div>
  );
}
