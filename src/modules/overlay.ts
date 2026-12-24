import { config } from "../../package.json";
import { getLocaleID, getString } from "../utils/locale";
import {
	getItemExtraProperty,
	setItemExtraProperty,
	clearItemExtraProperty,
} from "../utils/extraField";
import {
	getPref,
	initialiseDefaultPref,
	getPrefGlobalName,
} from "../utils/prefs";
import { patch } from "../utils/patcher";

const PIN_ITEMS_COLUMN_ID = "pinitems";
const PINNED_EXTRA_FIELD = "Pinned_Collections";
const PREF_SORT_ORDER = "pinitems-sort-order";
enum SortOrder {
	Ascending = 0,
	Descending = 1,
}

const PREF_SORT_ORDER_FILES = "pinitems-sort-order-files";
enum SortOrderFiles {
	Before = 0,
	After = 1,
}

export default class ZoteroPinItems {
	pinItemsColumnId?: string | false;
	pinItemsMenuId?: string | false;
	unpinItemsMenuId?: string | false;
	preferenceUpdateObservers?: symbol[];

	constructor() {
		this.initialiseDefaultPreferences();

		this.addPinItemsColumn();
		this.addRightClickMenuItems();
		this.addOverlayStyleSheet();
		this.addPreferencesMenu();
		this.addPreferenceUpdateObservers();
		void this.addClickListenerToItemTree();
	}

	public loadWindow(win: Window) {
		// Use Fluent for localization
		// As mentioned in https://groups.google.com/g/zotero-dev/c/wirqnj_EQUQ/m/ud3k0SpMAAAJ
		// As seen in https://github.com/zotero/make-it-red/blob/5a7ee1be2f147a327220c1e5a4129d6c6169999c/src-2.0/make-it-red.js#L33
		// eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
		win.MozXULElement.insertFTLIfNeeded("zotero-pin-items-addon.ftl");
	}

	public unload() {
		this.removePinItemsColumn();
		this.removeRightClickMenuItems();
		this.removePreferencesMenu();
		this.removePreferenceUpdateObservers();
	}

	initialiseDefaultPreferences() {
		initialiseDefaultPref(PREF_SORT_ORDER, SortOrder.Ascending);
		initialiseDefaultPref(PREF_SORT_ORDER_FILES, SortOrderFiles.After);
	}

	addPinItemsColumn() {
		this.pinItemsColumnId = Zotero.ItemTreeManager.registerColumn({
			dataKey: `${config.addonID.replaceAll("-", "_").replaceAll("@", "_at_").replaceAll(".", "_")}_${PIN_ITEMS_COLUMN_ID}`,
			// If we just want to show the icon, overwrite the label with htmlLabel (#1)
			htmlLabel: `<span xmlns="http://www.w3.org/1999/xhtml" class="icon icon-css icon-16" style="background: url(chrome://zotero/skin/16/universal/pin.svg) content-box no-repeat center/contain; fill: var(--fill-secondary); -moz-context-properties: fill;" />`,
			iconPath: "chrome://zotero/skin/16/universal/pin.svg", // this hides the sorting arrow
			label: getString("pinitems-column-name"),
			pluginID: "",
			dataProvider: (item: Zotero.Item, dataKey: string) => {
				return item.isRegularItem()
					? this.isItemPinned(item)
						? "T"
						: getPref(PREF_SORT_ORDER) == SortOrder.Ascending
							? "Z" // ascending: Z comes after T so secondary column will be sorted ascending if pinned items are on top
							: "F" // descending: F comes before T so secondary column will be sorted descending if pinned items are on top
					: getPref(PREF_SORT_ORDER_FILES) == SortOrderFiles.Before
						? "A" // "A" comes before "T", "F", or "Z"
						: "ZZ"; // "ZZ" comes after "T", "F", or "Z"
			},
			renderCell: (
				index: number,
				data: string,
				column: { className: string },
				isFirstColumn: boolean,
				doc: Document,
			) => {
				const cell = this.createSpanElement(
					`cell ${column.className}`,
					"",
					doc,
				);
				// always have an icon so we can click it to toggle the pin state
				// but hide it if the item isn't pinned
				const icon = this.createSpanElement(
					"icon icon-css icon-pin",
					"",
					doc,
				);
				cell.append(icon);
				if (data !== "T") {
					icon.style.visibility = "hidden";
				}

				return cell;
			},
			fixedWidth: true,
			width: "32",
			zoteroPersist: ["width", "hidden", "sortDirection"],
		});
	}

	async addClickListenerToItemTree() {
		// wait until the item tree is initialised so we can patch its _handleMouseDown function
		while (
			ZoteroPane.itemsView == false ||
			typeof ZoteroPane.itemsView.tree == "undefined"
		) {
			await new Promise<void>((resolve) => {
				setTimeout(() => {
					resolve();
				}, 1000);
			});
		}

		const toggleItemPinned = (item: Zotero.Item) =>
			this.toggleItemPinned(item);
		patch(
			ZoteroPane.itemsView.tree,
			"_handleMouseDown",
			// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
			(original: Function) =>
				function (this: object, e: MouseEvent, index: number) {
					// rangeParent seems to be the specific item in the DOM that was clicked
					// check that it's part of the pin items column
					const classList = e.rangeParent?.parentElement?.classList;
					if (
						classList != undefined &&
						classList.contains(
							"zotero-pin-items-hotmail-com-pinitems",
						)
					) {
						if (ZoteroPane.itemsView != false) {
							// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
							const row = ZoteroPane.itemsView.getRow(
								index,
							) as any;
							// actually the ref property does exist, but until it's added we need to disable TS
							// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
							const item: Zotero.Item = row.ref;
							toggleItemPinned(item);
						}
					}
					// eslint-disable-next-line prefer-rest-params
					original.apply(this, arguments);
				},
		);
	}

	createSpanElement(className: string, innerText: string, doc: Document) {
		const span = doc.createXULElement("span") as HTMLSpanElement;
		span.className = className;
		span.innerText = innerText;
		return span;
	}

	removePinItemsColumn() {
		if (this.pinItemsColumnId) {
			Zotero.ItemTreeManager.unregisterColumn(this.pinItemsColumnId);
			this.pinItemsColumnId = undefined;
		}
	}

	getSelectedCollection() {
		// If multiple collections are selected - return undefined
		// Zotero <10 has getSelectedCollection, Zotero 10 has getSelectedCollections
		let selectedCollections: Zotero.Collection[] = [];
		const zoteroPane = Zotero.getActiveZoteroPane();
		if (zoteroPane?.getSelectedCollections) {
			// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call
			selectedCollections = zoteroPane?.getSelectedCollections();
		} else {
			const collection = zoteroPane?.getSelectedCollection();
			if (collection) {
				selectedCollections = [collection];
			}
		}

		if (selectedCollections.length == 0) {
			return "library";
		} else if (selectedCollections.length == 1) {
			return selectedCollections[0].key;
		} else {
			return undefined;
		}
	}

	getItemPinnedCollections(item: Zotero.Item) {
		// value looks like
		// Pinned_Collections: collectionKey1,collectionKey2,collectionKey3
		const pinnedCollections = getItemExtraProperty(
			item,
			PINNED_EXTRA_FIELD,
		);
		if (pinnedCollections.length > 0) {
			return pinnedCollections[0].split(",");
		} else return [];
	}

	setItemPinnedCollections(item: Zotero.Item, collections: string[]) {
		if (collections.length > 0) {
			setItemExtraProperty(
				item,
				PINNED_EXTRA_FIELD,
				collections.join(","),
			);
		} else {
			clearItemExtraProperty(item, PINNED_EXTRA_FIELD);
		}
	}

	isItemPinned(item: Zotero.Item) {
		const selectedCollection = this.getSelectedCollection();
		if (selectedCollection) {
			return this.getItemPinnedCollections(item).includes(
				selectedCollection,
			);
		}
	}

	pinItem(item: Zotero.Item) {
		const pinnedCollections = this.getItemPinnedCollections(item);
		const currentCollection = this.getSelectedCollection();
		if (!currentCollection) {
			return;
		}
		if (!pinnedCollections.includes(currentCollection)) {
			pinnedCollections.push(currentCollection);
			this.setItemPinnedCollections(item, pinnedCollections);
			void item.saveTx();
		}
	}

	unpinItem(item: Zotero.Item) {
		const pinnedCollections = this.getItemPinnedCollections(item);
		const currentCollection = this.getSelectedCollection();
		if (!currentCollection) {
			return;
		}
		if (pinnedCollections.includes(currentCollection)) {
			this.setItemPinnedCollections(
				item,
				pinnedCollections.filter((key) => key != currentCollection),
			);
			void item.saveTx();
		}
	}

	toggleItemPinned(item: Zotero.Item) {
		if (this.isItemPinned(item)) {
			this.unpinItem(item);
		} else {
			this.pinItem(item);
		}
	}

	addRightClickMenuItems() {
		this.pinItemsMenuId = Zotero.MenuManager.registerMenu({
			menuID: "zotero-pin-items-pin",
			pluginID: config.addonID,
			target: "main/library/item",
			menus: [
				{
					menuType: "menuitem",
					l10nID: getLocaleID("pin-item"),
					l10nArgs: { numItems: 1 },
					icon: "chrome://zotero/skin/16/universal/pin.svg",
					onShowing: (event, context) => {
						// if the user has selected multiple collections, we don't offer to pin items
						if (!this.getSelectedCollection()) {
							context.setVisible(false);
							return;
						}
						const selectedItems = context.items?.filter((item) =>
							item.isRegularItem(),
						);

						if ((selectedItems?.length || 0) > 1) {
							// context.setL10nArgs("pin-items")
							context.setVisible(true); // multiple selected - show both
						} else if (selectedItems?.length == 1) {
							// context.setL10nArgs("pin-item")
							context.setVisible(
								!this.isItemPinned(selectedItems[0]) || false,
							); // pinned - hide pin button
						} else {
							context.setVisible(false);
						}
						// whether to show "pin item" or "pin items"
						context.setL10nArgs({
							numItems: selectedItems?.length || 0,
						});
					},
					onCommand: (event, context) => {
						context.items
							?.filter((item) => item.isRegularItem())
							.forEach((item) => this.pinItem(item));
					},
				},
			],
		});

		this.unpinItemsMenuId = Zotero.MenuManager.registerMenu({
			menuID: "zotero-pin-items-unpin",
			pluginID: config.addonID,
			target: "main/library/item",
			menus: [
				{
					menuType: "menuitem",
					l10nID: getLocaleID("unpin-item"),
					l10nArgs: { numItems: 1 },
					icon: "chrome://zotero/skin/16/universal/pin-remove.svg",
					onShowing: (event, context) => {
						// if the user has selected multiple collections, we don't offer to unpin items
						if (!this.getSelectedCollection()) {
							context.setVisible(false);
							return;
						}
						const selectedItems = context.items?.filter((item) =>
							item.isRegularItem(),
						);

						if ((selectedItems?.length || 0) > 1) {
							context.setVisible(true); // multiple selected - show both
						} else if (selectedItems?.length == 1) {
							context.setVisible(
								this.isItemPinned(selectedItems[0]) || false,
							); // pinned - show unpin button
						} else {
							context.setVisible(false);
						}
						// whether to show "unpin item" or "unpin items"
						context.setL10nArgs({
							numItems: selectedItems?.length || 0,
						});
					},
					onCommand: (event, context) => {
						context.items
							?.filter((item) => item.isRegularItem())
							.forEach((item) => this.unpinItem(item));
					},
				},
			],
		});
	}

	removeRightClickMenuItems() {
		if (this.pinItemsMenuId) {
			Zotero.MenuManager.unregisterMenu(this.pinItemsMenuId);
		}
		if (this.unpinItemsMenuId) {
			Zotero.MenuManager.unregisterMenu(this.unpinItemsMenuId);
		}
	}

	addOverlayStyleSheet() {
		// todo: it should be possible to just import this and have esbuild work it out
		// but I couldn't get that to work, so add the CSS manually.
		const link = window.document.createElement("link");
		link.id = `${config.addonRef}-overlay-stylesheet`;
		link.rel = "stylesheet";
		link.href = `chrome://${config.addonRef}/content/skin/default/overlay.css`;
		window.document.documentElement.appendChild(link);
	}

	addPreferencesMenu() {
		const prefOptions = {
			pluginID: config.addonID,
			src: rootURI + "chrome/content/preferences.xhtml",
			label: getString("pref-title"),
			image: `chrome://${config.addonRef}/content/icons/favicon.png`,
			defaultXUL: true,
		};
		void Zotero.PreferencePanes.register(prefOptions);
	}

	removePreferencesMenu() {
		Zotero.PreferencePanes.unregister(config.addonID);
	}

	addPreferenceUpdateObservers() {
		this.preferenceUpdateObservers = [
			Zotero.Prefs.registerObserver(
				getPrefGlobalName(PREF_SORT_ORDER),
				(value: string) => {
					this.removePinItemsColumn();
					this.addPinItemsColumn();
				},
				true,
			),
			Zotero.Prefs.registerObserver(
				getPrefGlobalName(PREF_SORT_ORDER_FILES),
				(value: string) => {
					this.removePinItemsColumn();
					this.addPinItemsColumn();
				},
				true,
			),
		];
	}

	removePreferenceUpdateObservers() {
		if (this.preferenceUpdateObservers) {
			for (const preferenceUpdateObserverSymbol of this
				.preferenceUpdateObservers) {
				Zotero.Prefs.unregisterObserver(preferenceUpdateObserverSymbol);
			}
			this.preferenceUpdateObservers = undefined;
		}
	}
}
