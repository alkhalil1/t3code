import { AsyncResult, Atom } from "effect/reactivity";
import { useEnvironmentQuery } from "../../state/query";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { ThreadRuleEditor } from "./ThreadOrganizationRow";

it("refreshes an empty directory and keeps edits through group creation, rename and membership changes", async () => {
  const state = { groups: [] as { id: string; name: string }[], save: vi.fn() };
  const directory = Atom.make(() => AsyncResult.success(state.groups));
  function Editor() {
    return (
      <ThreadRuleEditor
        directory={useEnvironmentQuery(directory)}
        projects={[]}
        rules={[]}
        updateSettings={state.save}
      />
    );
  }
  await using screen = await render(<Editor />);
  const refresh = screen.getByRole("button", { name: "Refresh" });
  await expect.element(screen.getByText(/Create a group from a thread menu/)).toBeVisible();
  state.groups = [{ id: "a", name: "Planning" }];
  await refresh.click();
  await screen.getByRole("button", { name: "Add rule" }).click();
  const destination = screen.getByRole("combobox", { name: "Destination group" });
  await destination.click();
  await page.getByRole("option", { name: "Planning" }).click();
  const phrases = screen.getByRole("textbox");
  await userEvent.fill(phrases, "spring");
  const save = screen.getByRole("button", { name: "Save rule" });
  await expect.element(save).toBeEnabled();
  state.groups = [{ id: "a", name: "Renamed" }];
  await refresh.click();
  await expect.element(destination).toHaveTextContent("Renamed");
  state.groups = [];
  await refresh.click();
  await expect.element(save).toBeDisabled();
  await expect.element(phrases).toHaveValue("spring");
  state.groups = [{ id: "b", name: "Renamed" }];
  await refresh.click();
  await expect.element(save).toBeDisabled();
  await destination.click();
  await page.getByRole("option", { name: "Renamed" }).click();
  await save.click();
  expect(state.save.mock.calls[0]?.[0]).toEqual({
    threadOrganizationRules: [{ groupId: "b", phrases: ["spring"] }],
  });
});
