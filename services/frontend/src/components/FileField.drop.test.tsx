// Drag and drop on the shared file card: a valid file is taken and shown, a refused one leaves everything as it was.
import { afterEach, describe, expect, it, vi } from "vitest";

import { SOURCE_ACCEPT, SOURCE_MESSAGES, sourceMaxBytes, sourceTooLarge } from "../lib/medical-sources";
import { type Node, mount } from "../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../test/mini-react")).hooks,
}));

const { FileField } = await import("./FileField");

const file = (name: string, size = 10) => new File(["x".repeat(size)], name);
const event = (files: File[], types: string[] = ["Files"]) => ({ preventDefault: vi.fn(), dataTransfer: { types, files } });
type Handler = (e: unknown) => void;

function setup(over: Partial<Parameters<typeof FileField>[0]> = {}) {
  const onSelect = vi.fn();
  const props = {
    id: "f",
    label: "קובץ (PDF, MD או TXT)",
    accept: SOURCE_ACCEPT,
    disabled: false,
    file: null,
    onSelect,
    badTypeMessage: SOURCE_MESSAGES.badType,
    checkFile: (f: File) => (f.size > sourceMaxBytes(f.name) ? sourceTooLarge(f.name) : null),
    ...over,
  };
  const screen = mount(<FileField {...props} />);
  const root = () => screen.nodes().find((n: Node) => n.props.onDrop)!;
  const fire = (name: "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop", e: unknown) => (root().props[name] as Handler)(e);
  return { screen, root, fire, onSelect };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dropping a file on the file card", () => {
  it("takes a valid file, and prevents the browser from opening it", () => {
    const { fire, onSelect } = setup();
    const over = event([file("book.md")]);
    fire("onDragOver", over);
    expect(over.preventDefault).toHaveBeenCalled();
    const dropped = event([file("book.md"), file("other.txt")]);
    fire("onDrop", dropped);
    expect(dropped.preventDefault).toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect.mock.calls[0][0].name).toBe("book.md"); // the first file only
  });

  it("puts the file into the real input, so the form still sends it", () => {
    const transfer = { items: { add: vi.fn() }, files: ["FILES"] };
    vi.stubGlobal("DataTransfer", function () { return transfer; });
    const { screen, fire } = setup();
    const input = screen.nodes().find((n: Node) => n.type === "input")!;
    const fake = { files: null as unknown };
    (input.props.ref as { current: unknown }).current = fake;
    const dropped = file("book.pdf");
    fire("onDrop", event([dropped]));
    expect(transfer.items.add).toHaveBeenCalledWith(dropped);
    expect(fake.files).toBe(transfer.files);
  });

  it("shows the chosen name and size the way a click does, and announces it", () => {
    const { screen } = setup({ file: file("book.md", 2048) });
    expect(screen.text()).toContain("book.md");
    expect(screen.text()).toContain("2 KB");
    const status = screen.nodes().find((n: Node) => n.props.role === "status")!;
    expect(status.children.join("")).toContain("נבחר הקובץ book.md, 2 KB");
  });

  it.each([["photo.png"], ["notes.docx"], ["noextension"]])("refuses %s: the type message, and nothing is selected", (name) => {
    const { screen, fire, onSelect } = setup();
    fire("onDrop", event([file(name)]));
    expect(onSelect).not.toHaveBeenCalled();
    const alert = screen.nodes().find((n: Node) => n.props.role === "alert")!;
    expect(alert.children.join("")).toBe(SOURCE_MESSAGES.badType);
  });

  it("refuses a file over the limit with the existing message, by type: 200 KB for text, 5 MB for a PDF", () => {
    const { screen, fire, onSelect } = setup();
    fire("onDrop", event([file("big.md", 200 * 1024 + 1)]));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.text()).toContain(SOURCE_MESSAGES.tooLarge);
    fire("onDrop", event([file("big.pdf", 5 * 1024 * 1024 + 1)]));
    expect(screen.text()).toContain(SOURCE_MESSAGES.tooLargePdf);
    fire("onDrop", event([file("fine.pdf", 3 * 1024 * 1024)]));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.text()).not.toContain("גדול מדי"); // a good drop clears the message
  });

  it("keeps the previous file after a refused drop", () => {
    const { fire, onSelect } = setup({ file: file("kept.md") });
    fire("onDrop", event([file("bad.png")]));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("toggles the drag-over state on enter and leave, also across child elements", () => {
    const { root, fire } = setup();
    expect(root().props["data-dragging"]).toBe(false);
    fire("onDragEnter", event([]));
    fire("onDragEnter", event([])); // a child of the card
    expect(root().props["data-dragging"]).toBe(true);
    fire("onDragLeave", event([]));
    expect(root().props["data-dragging"]).toBe(true);
    fire("onDragLeave", event([]));
    expect(root().props["data-dragging"]).toBe(false);
    fire("onDragEnter", event([]));
    fire("onDrop", event([file("a.md")]));
    expect(root().props["data-dragging"]).toBe(false);
  });

  it("ignores a drag that carries no files (selected text, a link)", () => {
    const { root, fire, onSelect } = setup();
    const text = event([], ["text/plain"]);
    fire("onDragEnter", text);
    fire("onDrop", text);
    expect(text.preventDefault).not.toHaveBeenCalled();
    expect(root().props["data-dragging"]).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  // Named: a field that is disabled (a file going up) takes no drop, and shows no drag-over state.
  it("test_disabled_field_takes_no_drop", () => {
    const { root, fire, onSelect } = setup({ disabled: true });
    fire("onDragEnter", event([file("a.md")]));
    expect(root().props["data-dragging"]).toBe(false);
    fire("onDrop", event([file("a.md")]));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("respects each field's own accept list: an audio field refuses a .md and takes a .m4a", () => {
    const { fire, onSelect, screen } = setup({ accept: ".mp3,.m4a", badTypeMessage: undefined, checkFile: undefined });
    fire("onDrop", event([file("notes.md")]));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.text()).toContain("סוג הקובץ לא נתמך.");
    fire("onDrop", event([file("SESSION.M4A")]));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("still opens the picker by label, for a click and the keyboard", () => {
    const { screen } = setup();
    const label = screen.nodes().find((n: Node) => n.type === "label")!;
    expect(label.props.htmlFor).toBe("f");
    const input = screen.nodes().find((n: Node) => n.type === "input")!;
    expect(input.props.id).toBe("f");
    expect(input.props.tabIndex).toBeUndefined();
  });
});
