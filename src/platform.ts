type StorageItems = Record<string, unknown>;

interface StorageArea {
	get: (
		keys: StorageItems,
		callback?: (items?: StorageItems) => void
	) => Promise<StorageItems> | undefined;
	set: (items: StorageItems, callback?: () => void) => Promise<void> | void;
}

interface ExtensionApi {
	storage: { local: StorageArea };
	runtime: {
		getURL: (path: string) => string;
		lastError?: { message?: string };
	};
}

type GlobalWithChromeApi = typeof globalThis & {
	chrome?: ExtensionApi;
};

const getExtensionApi = (): ExtensionApi => {
	const api = (globalThis as GlobalWithChromeApi).chrome;
	if (!api) {
		throw new Error("Markdown Monroe extension APIs are unavailable");
	}
	return api;
};

const storageError = (): Error | undefined => {
	const lastError = (globalThis as GlobalWithChromeApi).chrome?.runtime
		.lastError;
	if (!lastError) {
		return undefined;
	}
	return new Error(lastError.message || "Storage request failed");
};

const isStorageRecord = (value: unknown): value is StorageItems =>
	typeof value === "object" && value !== null;

const getStorageValue = <T>(
	area: StorageArea,
	key: string,
	fallback: T
): Promise<T> =>
	// chrome.storage reports through a callback, and only a promise built by hand can be settled from one.
	// oxlint-disable-next-line promise/avoid-new
	new Promise((resolve, reject) => {
		let settled = false;
		const succeed = (value: T) => {
			if (settled) {
				return;
			}
			settled = true;
			resolve(value);
		};
		const fail = (error: unknown) => {
			if (settled) {
				return;
			}
			settled = true;
			reject(error);
		};
		const accept = (items: unknown) => {
			const failure = storageError();
			if (failure) {
				fail(failure);
				return;
			}
			if (!isStorageRecord(items)) {
				fail(new Error("Storage read failed"));
				return;
			}
			succeed((items[key] as T | undefined) ?? fallback);
		};

		try {
			// The callback form is used on purpose: it is how a read that ends with runtime.lastError or without items is seen.
			// oxlint-disable-next-line promise/prefer-await-to-callbacks
			const result = area.get({ [key]: fallback }, accept);
			if (result && typeof result.then === "function") {
				// Both handlers settle the promise built above, and an executor must not return.
				// oxlint-disable-next-line promise/prefer-catch, promise/catch-or-return
				result.then(accept, fail);
			}
		} catch (error) {
			fail(error);
		}
	});

const setStorageValue = (
	area: StorageArea,
	key: string,
	value: unknown
): Promise<void> =>
	// chrome.storage reports through a callback, and only a promise built by hand can be settled from one.
	// oxlint-disable-next-line promise/avoid-new
	new Promise((resolve, reject) => {
		let settled = false;
		const succeed = () => {
			if (settled) {
				return;
			}
			settled = true;
			resolve();
		};
		const fail = (error: unknown) => {
			if (settled) {
				return;
			}
			settled = true;
			reject(error);
		};

		try {
			// The callback form is used on purpose, for the same reason as in getStorageValue.
			// oxlint-disable-next-line promise/prefer-await-to-callbacks
			const result = area.set({ [key]: value }, () => {
				const failure = storageError();
				if (failure) {
					fail(failure);
					return;
				}
				succeed();
			});
			if (result && typeof result.then === "function") {
				// Both handlers settle the promise built above, and an executor must not return.
				// oxlint-disable-next-line promise/prefer-catch, promise/catch-or-return
				result.then(() => succeed(), fail);
			}
		} catch (error) {
			fail(error);
		}
	});

export const readPreference = async <T>(
	key: string,
	fallback: T
): Promise<T> => {
	try {
		return await getStorageValue(
			getExtensionApi().storage.local,
			key,
			fallback
		);
	} catch {
		return fallback;
	}
};

const preferenceWriteTails = new Map<string, Promise<void>>();

export const writePreference = async (
	key: string,
	value: unknown
): Promise<void> => {
	const previous = preferenceWriteTails.get(key) ?? Promise.resolve();
	// This handler writes storage and swallows its errors on purpose, so it has nothing to return.
	// oxlint-disable-next-line promise/always-return
	const write = previous.then(async () => {
		try {
			await setStorageValue(getExtensionApi().storage.local, key, value);
		} catch {
			// Preferences are an enhancement; a browser policy or private window may deny storage.
		}
	});
	preferenceWriteTails.set(key, write);
	await write;
};

export const extensionUrl = (path: string): string =>
	getExtensionApi().runtime.getURL(path);
