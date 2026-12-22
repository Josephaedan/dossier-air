import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ enterSetup: vi.fn(), testDatabase: vi.fn(), finishSetup: vi.fn() }));
vi.mock("./actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { EnterSetupForm, SetupForm } from "./setup-forms";

const PLACEHOLDER = "postgresql://postgres.abc:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres";
const signIn = () => screen.queryByRole("region", { name: /sign-in password/i });
const connect = () => screen.getByRole("button", { name: "Connect" });

beforeEach(() => {
  for (const action of Object.values(actions)) action.mockReset();
  actions.testDatabase.mockResolvedValue({ ok: true, data: { host: "aws-0-eu-west-1.pooler.supabase.com" } });
  actions.finishSetup.mockResolvedValue({ ok: false, error: "Nope." });
});

describe("SetupForm", () => {
  it("shows the connection string, and takes the password in a field of its own", async () => {
    const user = userEvent.setup();
    render(<SetupForm hasDatabase={false} />);
    const connection = screen.getByLabelText("Connection string");
    await user.click(connection);
    await user.paste(PLACEHOLDER);
    expect(connection).toHaveAttribute("type", "text");
    expect(connection).toHaveValue(PLACEHOLDER);
    await user.type(screen.getByLabelText("Database password"), "s3cret");
    await user.click(connect());
    expect(actions.testDatabase).toHaveBeenCalledWith({ connection: PLACEHOLDER, databasePassword: "s3cret" });
  });

  it("moves a pasted string's password to the password field, out of sight", async () => {
    const user = userEvent.setup();
    render(<SetupForm hasDatabase={false} />);
    await user.click(screen.getByLabelText("Connection string"));
    await user.paste("postgresql://me:hunter2@ep-calm.eu.aws.neon.tech/neondb");
    expect(screen.getByLabelText("Connection string")).toHaveValue("postgresql://me:[YOUR-PASSWORD]@ep-calm.eu.aws.neon.tech/neondb");
    expect(screen.getByLabelText("Database password")).toHaveValue("hunter2");
    expect(screen.getByLabelText("Database password")).toHaveAttribute("type", "password");
    expect(screen.getByText(/filled in from the connection string/)).toBeInTheDocument();
  });

  it("asks for the sign-in password only once the database is connected, and hides it again on Change", async () => {
    const user = userEvent.setup();
    render(<SetupForm hasDatabase={false} />);
    expect(signIn()).not.toBeInTheDocument();

    actions.testDatabase.mockResolvedValueOnce({ ok: false, error: "The database didn't answer." });
    await user.click(screen.getByLabelText("Connection string"));
    await user.paste(PLACEHOLDER);
    await user.type(screen.getByLabelText("Database password"), "s3cret");
    await user.click(connect());
    expect(await screen.findByText("The database didn't answer.")).toBeInTheDocument();
    expect(signIn()).not.toBeInTheDocument();

    await user.click(connect());
    expect(await screen.findByRole("region", { name: /sign-in password/i })).toHaveTextContent("whenever you open your site in a new browser, or after you've been signed out");
    expect(screen.getByText(/Connected to aws-0-eu-west-1/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Database password")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Dossier Air password")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Change database" }));
    expect(signIn()).not.toBeInTheDocument();
    expect(screen.getByLabelText("Connection string")).toHaveValue(PLACEHOLDER);
  });

  it("goes straight to the sign-in password when the deployment came with a database", () => {
    render(<SetupForm hasDatabase />);
    expect(signIn()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change database" })).not.toBeInTheDocument();
  });

  it("sends the database and the sign-in password together, and shows what went wrong", async () => {
    const user = userEvent.setup();
    render(<SetupForm hasDatabase />);
    await user.type(screen.getByLabelText("Dossier Air password"), "a long password");
    await user.type(screen.getByLabelText("Same password again"), "another password");
    await user.click(screen.getByRole("button", { name: "Finish setup" }));
    expect(screen.getByText("The two passwords aren't the same.")).toBeInTheDocument();
    expect(actions.finishSetup).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("Same password again"));
    await user.type(screen.getByLabelText("Same password again"), "a long password");
    await user.click(screen.getByRole("button", { name: "Finish setup" }));
    expect(actions.finishSetup).toHaveBeenCalledWith({ connection: "", databasePassword: "", password: "a long password" });
    expect(await screen.findByText("Nope.")).toBeInTheDocument();
  });
});

describe("showing what's typed", () => {
  it("shows and hides every password, each on its own", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<EnterSetupForm />);
    const check = async (label: string) => {
      const field = screen.getByLabelText(label);
      expect(field).toHaveAttribute("type", "password");
      await user.click(screen.getByRole("button", { name: `Show ${label}` }));
      expect(field).toHaveAttribute("type", "text");
      await user.click(screen.getByRole("button", { name: `Hide ${label}` }));
      expect(field).toHaveAttribute("type", "password");
    };
    await check("Temporary password");
    unmount();
    const database = render(<SetupForm hasDatabase={false} />);
    await check("Database password");
    database.unmount();
    render(<SetupForm hasDatabase />);
    await check("Dossier Air password");
    await check("Same password again");
  });
});
