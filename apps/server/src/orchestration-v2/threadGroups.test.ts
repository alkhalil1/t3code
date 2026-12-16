import { ProjectId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "vite-plus/test";
import { newGroupFor } from "./threadGroups.ts";
import { matchThreadGroupId, organizationPrompt } from "./threadOrganization.ts";

it("requires a unique target across all applicable literal phrase matches", () => {
  const projectId = ProjectId.make("app");
  const rules = [
    { groupId: "docs", phrases: ["user guide", "C++"] },
    { groupId: "docs", phrases: ["handbook"] },
    { groupId: "sales", projectId, phrases: ["lead", "CRM"] },
  ];
  const match = (text: string) => matchThreadGroupId(rules, projectId, text);
  assert.equal(match("Write the USER\n guide and handbook."), "docs");
  assert.equal(match("Document C++."), "docs");
  assert.isUndefined(match("A leadership course in C."));
  assert.equal(match("CRM, please"), "sales");
  assert.isUndefined(match("A CRM handbook"));
  assert.isUndefined(matchThreadGroupId([...rules].reverse(), projectId, "A CRM handbook"));
  assert.equal(matchThreadGroupId(rules, ProjectId.make("lib"), "A CRM handbook"), "docs");
});

it("uses only the written prompt, ignoring generated attachment labels and effort markers", () => {
  const file = "[report.pdf](t3-context://v1/file/file-1)";
  const image = "![guide.png](t3-context://v1/image/image-1)";
  assert.equal(organizationPrompt(file), "");
  assert.equal(organizationPrompt(`Ultrathink:\n${file} ${image}`), "");
  assert.equal(organizationPrompt(`Ultrathink:\nWrite a guide ${file}`), "Write a guide");
  assert.equal(
    organizationPrompt("[report](https://example.com)"),
    "[report](https://example.com)",
  );
});

it("keeps a Myanmar vowel sign with its letter when the name is cut", () => {
  const group = newGroupFor({
    title: `${"a".repeat(79)}ပါ`,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
  });
  assert.equal(group?.name, "a".repeat(79));
});
