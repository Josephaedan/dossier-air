# The first setup happens in the browser and is saved in private Blob

The deploy button asks for one temporary password and creates a private Blob store. The Owner then opens the site, enters that password, pastes a database connection and chooses the sign-in password. Dossier Air runs its own migrations and saves the password hash, a secret it generates and the connection strings in one file, `setup/setup.json`, which can be written only once. Environment variables win over it, so a deployment set up by hand works as before, and `DOSSIER_PASSWORD` replaces a forgotten password.

A running deployment can't set its own environment variables, and the database can't hold its own address, so the setup needs another place. The Blob store is one the app already needs ([ADR-0008](0008-files-in-private-blob.md)). If the store can't be read, the app stays closed rather than offering setup again: otherwise an outage would let a stranger take the site over. Vercel shares the store with previews, so only the production deployment reads or saves the setup.

## Considered Options

- Asking for everything on the deploy page: what we had. It needed a password hash made on a computer with Node.js, and two random secrets.
- Setting Vercel's variables through its API: needs an access token to the Owner's Vercel account, which can do far more than this.
- Creating the database with the button: ties everyone to one provider. Neon's and Supabase's sign-ins for creating one from the site need a registered partner or app secret, which a self-hosted copy can't keep.
- Opening setup to the first visitor, with no temporary password: whoever finds the address first owns the site.
- Encrypting the saved file: the key would have to be a variable, which is the step this removes.
