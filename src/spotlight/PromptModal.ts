import { App, Modal, Setting } from "obsidian";
import { isImeEvent } from "./keymap";

interface PromptOptions {
	title: string;
	/** A line under the title, e.g. which notes the action will change. */
	desc?: string;
	initial?: string;
	/** Example shown greyed-out in an empty field (nothing is submitted by accident). */
	placeholder?: string;
	cta?: string;
	onSubmit: (value: string) => void;
}

export class PromptModal extends Modal {
	private inputEl!: HTMLInputElement;

	constructor(
		app: App,
		private opts: PromptOptions
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.opts.title).setHeading();
		if (this.opts.desc) contentEl.createEl("p", { cls: "setting-item-description", text: this.opts.desc });

		new Setting(contentEl)
			.addText((text) => {
				this.inputEl = text.inputEl;
				text.setValue(this.opts.initial ?? "");
				if (this.opts.placeholder) text.setPlaceholder(this.opts.placeholder);
			})
			.addButton((btn) =>
				btn
					.setButtonText(this.opts.cta ?? "OK")
					.setCta()
					.onClick(() => this.submit())
			);

		this.inputEl.focus();
		this.inputEl.select();
		this.inputEl.addEventListener("keydown", (evt) => {
			// The Enter that confirms an IME candidate belongs to the composition.
			if (evt.key === "Enter" && !isImeEvent(evt)) {
				evt.preventDefault();
				this.submit();
			}
		});
	}

	private submit(): void {
		const value = this.inputEl.value.trim();
		if (!value) return;
		this.opts.onSubmit(value);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
