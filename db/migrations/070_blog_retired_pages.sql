CREATE TABLE blog_retired_pages (
  space_slug text NOT NULL REFERENCES spaces(slug) ON DELETE CASCADE,
  page_id text NOT NULL,
  PRIMARY KEY (space_slug, page_id)
);

INSERT INTO blog_retired_pages(space_slug, page_id)
SELECT b.space_slug, b.page_id FROM blog_posts b
JOIN spaces s ON s.slug = b.space_slug
WHERE NOT EXISTS (SELECT FROM pages_index p WHERE p.space_slug = b.space_slug AND p.id = b.page_id);

CREATE FUNCTION clear_restored_blog_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM blog_retired_pages WHERE space_slug = NEW.space_slug AND page_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER blog_identity_restored AFTER INSERT ON pages_index
  FOR EACH ROW WHEN (NEW.kind = 'doc') EXECUTE FUNCTION clear_restored_blog_identity();
