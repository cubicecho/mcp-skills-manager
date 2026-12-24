-- A skill's name is its tool name, which takes no dots: "a.b" becomes "a_b", or "a_b__2" when that is taken.
DO $$
DECLARE
  skill record;
  base text;
  candidate text;
  number int;
BEGIN
  FOR skill IN SELECT id, name FROM skills WHERE name LIKE '%.%' ORDER BY name COLLATE "C" LOOP
    base := replace(skill.name, '.', '_');
    candidate := base;
    number := 2;
    WHILE EXISTS (SELECT 1 FROM skills WHERE name = candidate) LOOP
      candidate := left(base, 64 - length('__' || number)) || '__' || number;
      number := number + 1;
    END LOOP;
    UPDATE skills SET name = candidate WHERE id = skill.id;
  END LOOP;
END $$;
