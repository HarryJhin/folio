ALTER TABLE pages_index ADD COLUMN blog_fields jsonb;

CREATE TABLE blog_settings (
  space_slug text PRIMARY KEY,
  index_ids text[] NOT NULL,
  undated_ids text[] NOT NULL
);

CREATE TABLE blog_posts (
  space_slug text NOT NULL REFERENCES blog_settings ON DELETE CASCADE,
  page_id text NOT NULL,
  slug text,
  issue text,
  ready_at timestamptz,
  first_published_at timestamptz,
  legacy boolean NOT NULL DEFAULT false,
  PRIMARY KEY (space_slug, page_id)
);

CREATE INDEX blog_posts_due ON blog_posts(ready_at)
  WHERE ready_at IS NOT NULL AND first_published_at IS NULL AND NOT legacy;

CREATE TABLE blog_post_slugs (
  space_slug text NOT NULL,
  slug text NOT NULL,
  page_id text NOT NULL,
  PRIMARY KEY (space_slug, slug),
  FOREIGN KEY (space_slug, page_id) REFERENCES blog_posts ON DELETE CASCADE
);

CREATE FUNCTION refresh_blog_post(site text, target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  settings blog_settings%ROWTYPE;
  post blog_posts%ROWTYPE;
  page pages_index%ROWTYPE;
  first_time timestamptz;
  due timestamptz;
  next_slug text;
  frozen_slug text;
  next_issue text;
  open_now boolean;
  imported boolean;
  seen_at timestamptz;
BEGIN
  SELECT * INTO settings FROM blog_settings WHERE space_slug = site FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO post FROM blog_posts WHERE space_slug = site AND page_id = target;
  SELECT * INTO page FROM pages_index WHERE space_slug = site AND id = target;
  imported := target = ANY(settings.undated_ids) OR coalesce(post.legacy,false);
  seen_at := clock_timestamp();
  first_time := post.first_published_at;
  IF NOT imported AND first_time IS NULL AND post.ready_at <= seen_at THEN first_time := post.ready_at; END IF;
  frozen_slug := CASE WHEN first_time IS NOT NULL OR (imported AND post.slug IS NOT NULL) THEN post.slug END;
  IF page.id IS NULL OR page.kind <> 'doc' OR target = ANY(settings.index_ids) THEN
    IF frozen_slug IS NULL THEN
      DELETE FROM blog_post_slugs WHERE space_slug = site AND page_id = target;
    END IF;
    UPDATE blog_posts SET ready_at = NULL, slug = frozen_slug, issue = NULL, first_published_at = first_time
      WHERE space_slug = site AND page_id = target;
    RETURN;
  END IF;
  INSERT INTO blog_posts(space_slug,page_id,legacy) VALUES (site,target,imported) ON CONFLICT DO NOTHING;
  next_issue := page.blog_fields->>'issue';
  IF next_issue IS NULL AND (page.blog_fields IS NULL OR (page.blog_fields->>'date' IS NULL AND NOT target = ANY(settings.undated_ids))) THEN
    next_issue := 'date';
  END IF;
  next_slug := coalesce(page.blog_fields->>'slug', frozen_slug,
    regexp_replace(regexp_replace(page.path, '^.*/', ''), '\.[mM][dD][xX]?$', ''));
  IF next_issue IS NULL AND (
    next_slug ~ '^[[:space:]]*$' OR next_slug IN ('.','..') OR lower(right(next_slug, 3)) = '.md'
    OR next_slug ~ '[[:cntrl:]/]' OR strpos(next_slug, chr(92)) > 0 OR octet_length(next_slug) > 512
  ) THEN
    next_issue := 'slug';
  END IF;
  IF next_issue IS NULL AND EXISTS (
    SELECT FROM blog_post_slugs s WHERE s.space_slug = site AND s.slug = next_slug AND s.page_id <> target
  ) THEN next_issue := 'slug-conflict'; END IF;

  IF next_issue IS NULL AND coalesce((page.blog_fields->>'published')::boolean,true) THEN
    SELECT EXISTS (SELECT FROM blog_open_pages WHERE space_slug = site AND id = target) INTO open_now;
    IF open_now THEN
      due := greatest((page.blog_fields->>'date')::timestamptz, seen_at);
      IF post.ready_at IS NOT NULL AND post.ready_at <= seen_at AND due = seen_at THEN due := post.ready_at; END IF;
      IF post.slug IS DISTINCT FROM next_slug THEN
        INSERT INTO blog_post_slugs(space_slug,slug,page_id) VALUES(site,next_slug,target) ON CONFLICT DO NOTHING;
      END IF;
      IF NOT imported AND first_time IS NULL AND due <= seen_at THEN first_time := due; END IF;
    END IF;
  END IF;
  IF frozen_slug IS NULL AND NOT imported THEN
    DELETE FROM blog_post_slugs WHERE space_slug = site AND page_id = target AND (due IS NULL OR slug <> next_slug);
  END IF;
  UPDATE blog_posts SET slug = CASE WHEN due IS NOT NULL THEN next_slug ELSE frozen_slug END,
    issue = next_issue, ready_at = due, first_published_at = first_time, legacy = imported
    WHERE space_slug = site AND page_id = target;
END $$;

CREATE FUNCTION refresh_blog_space(site text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target text;
BEGIN
  IF NOT EXISTS (SELECT FROM blog_settings WHERE space_slug = site) THEN RETURN; END IF;
  FOR target IN SELECT id FROM pages_index WHERE space_slug = site AND kind = 'doc' ORDER BY id LOOP
    PERFORM refresh_blog_post(site,target);
  END LOOP;
END $$;

CREATE FUNCTION blog_page_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM refresh_blog_post(OLD.space_slug,OLD.id);
    PERFORM refresh_blog_space(OLD.space_slug);
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM refresh_blog_post(NEW.space_slug,NEW.id);
  ELSIF OLD.space_slug <> NEW.space_slug OR OLD.path <> NEW.path OR OLD.is_index <> NEW.is_index OR OLD.kind <> NEW.kind THEN
    IF OLD.space_slug <> NEW.space_slug THEN
      PERFORM refresh_blog_post(OLD.space_slug,OLD.id);
      PERFORM refresh_blog_space(OLD.space_slug);
    END IF;
    PERFORM refresh_blog_space(NEW.space_slug);
  ELSIF OLD.blog_fields IS DISTINCT FROM NEW.blog_fields THEN
    PERFORM refresh_blog_post(NEW.space_slug,NEW.id);
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER blog_page_changed AFTER INSERT OR DELETE OR UPDATE OF blog_fields,space_slug,path,is_index,kind ON pages_index
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION blog_page_changed();

CREATE FUNCTION blog_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE site text;
BEGIN
  IF TG_TABLE_NAME = 'spaces' THEN
    IF TG_OP = 'DELETE' THEN
      DELETE FROM blog_posts WHERE space_slug = OLD.slug;
      RETURN NULL;
    END IF;
    IF OLD.visibility IS DISTINCT FROM NEW.visibility THEN PERFORM refresh_blog_space(NEW.slug); END IF;
  ELSE
    SELECT space_slug INTO site FROM pages_index WHERE id = coalesce(NEW.page_id, OLD.page_id);
    PERFORM refresh_blog_space(site);
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER blog_space_visibility AFTER UPDATE OF visibility OR DELETE ON spaces
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION blog_access_changed();
CREATE CONSTRAINT TRIGGER blog_page_access AFTER INSERT OR DELETE ON page_access
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION blog_access_changed();
