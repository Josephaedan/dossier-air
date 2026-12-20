-- Hosted AI only (ADR-0005): Ollama and LM Studio are removed, and Vercel AI Gateway is added.
-- Nothing stores a column of this type (settings are key-value rows), so the type is recreated.
DROP TYPE "AiProvider";

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('AI_GATEWAY', 'OPENAI', 'ANTHROPIC', 'MISTRAL');
