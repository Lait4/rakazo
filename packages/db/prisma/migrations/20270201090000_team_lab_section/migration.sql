-- Our change (0033): the sealed lab section of a team's proposal package.
-- Written only when a package is imported; no tool edits or clears it, so the team that ships
-- a proposal cannot rewrite what grades it. The hash is the authority, the JSON is the block.
ALTER TABLE "teams" ADD COLUMN "labJson" TEXT;
ALTER TABLE "teams" ADD COLUMN "labHash" TEXT;
