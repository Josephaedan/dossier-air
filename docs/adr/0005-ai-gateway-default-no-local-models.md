# Hosted AI only, with Vercel AI Gateway as the default

Local model servers (Ollama, LM Studio) are removed, because a hosted deployment can't reach a model on the Owner's own machine. Vercel AI Gateway is the default provider: one key reaches many models, and it has spend budgets, which the Public resume relies on to cap Visitor costs separately from the Owner's own use. Owners can still use their own OpenAI, Anthropic or Mistral key instead.

## Considered Options

- Allow a user-supplied remote URL for a self-hosted model: rejected for now, since it reintroduces a machine to run and an exposed endpoint, against the product's point.
