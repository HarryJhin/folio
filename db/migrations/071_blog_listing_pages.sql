-- A page that holds a base and has neither a date nor a front matter issue lists other pages: it is never a post.
CREATE FUNCTION blog_listing(fields jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce((fields->>'listing')::boolean, false) AND fields->>'date' IS NULL AND fields->>'issue' IS NULL
$$;

ALTER TABLE blog_settings ALTER COLUMN index_ids SET DEFAULT '{}';

CREATE OR REPLACE FUNCTION refresh_blog_post(site text, target text) RETURNS void LANGUAGE plpgsql AS $$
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
  IF page.id IS NULL OR page.kind <> 'doc' OR blog_listing(page.blog_fields) THEN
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

SELECT refresh_blog_space(space_slug) FROM blog_settings;
