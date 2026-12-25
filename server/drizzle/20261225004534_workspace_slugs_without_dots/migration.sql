-- A workspace's slug follows the rule of a skill's name: "a.b" becomes "a_b", or "a_b__2" when that is taken.
DO $$
DECLARE
  workspace record;
  base text;
  candidate text;
  number int;
BEGIN
  FOR workspace IN SELECT id, slug FROM workspaces WHERE slug LIKE '%.%' ORDER BY slug COLLATE "C" LOOP
    base := replace(workspace.slug, '.', '_');
    candidate := base;
    number := 2;
    WHILE EXISTS (SELECT 1 FROM workspaces WHERE slug = candidate) LOOP
      candidate := left(base, 64 - length('__' || number)) || '__' || number;
      number := number + 1;
    END LOOP;
    UPDATE workspaces SET slug = candidate WHERE id = workspace.id;
  END LOOP;
END $$;
