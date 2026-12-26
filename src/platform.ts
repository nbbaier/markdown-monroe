type StorageItems = Record<string, unknown>;

interface StorageArea {
	get(
		keys: StorageItems,
		callback?: (items?: StorageItems) => void
	): Promise<StorageItems> | undefined;
	set(items: StorageItems, callback?: () => void): Promise<void> | void;
}

interface ExtensionApi {
	storage: { local: StorageArea };
	runtime: { getURL(path: string): string; lastError?: { message?: string } };
}

type GlobalWithChromeApi = typeof globalThis & {
	chrome?: ExtensionApi;
};

function getExtensionApi(): ExtensionApi {
	const api = (globalThis as GlobalWithChromeApi).chrome;
	if (!api) {
		throw new Error("Markdown Monroe extension APIs are unavailable");
	}
	return api;
}

function storageError(): Error | undefined {
	const lastError = (globalThis as GlobalWithChromeApi).chrome?.runtime
		.lastError;
	if (!lastError) {
		return undefined;
	}
	return new Error(lastError.message || "Storage request failed");
}

function isStorageRecord(value: unknown): value is StorageItems {
	return typeof value === "object" && value !== null;
}

function getStorageValue<T>(
	area: StorageArea,
	key: string,
	fallback: T
): Promise<T> {
	return new Promise((resolve, reject) => {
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
			const result = area.get({ [key]: fallback }, accept);
			if (result && typeof result.then === "function") {
				result.then(accept, fail);
			}
		} catch (error) {
			fail(error);
		}
	});
}

function setStorageValue(
	area: StorageArea,
	key: string,
	value: unknown
): Promise<void> {
	return new Promise((resolve, reject) => {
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
			const result = area.set({ [key]: value }, () => {
				const failure = storageError();
				if (failure) {
					fail(failure);
					return;
				}
				succeed();
			});
			if (result && typeof result.then === "function") {
				result.then(() => succeed(), fail);
			}
		} catch (error) {
			fail(error);
		}
	});
}

export async function readPreference<T>(key: string, fallback: T): Promise<T> {
	try {
		return await getStorageValue(
			getExtensionApi().storage.local,
			key,
			fallback
		);
	} catch {
		return fallback;
	}
}

const preferenceWriteTails = new Map<string, Promise<void>>();

export async function writePreference(
	key: string,
	value: unknown
): Promise<void> {
	const previous = preferenceWriteTails.get(key) ?? Promise.resolve();
	const write = previous.then(async () => {
		try {
			await setStorageValue(getExtensionApi().storage.local, key, value);
		} catch {
			// Preferences are an enhancement; a browser policy or private window may deny storage.
		}
	});
	preferenceWriteTails.set(key, write);
	await write;
}

export function extensionUrl(path: string): string {
	return getExtensionApi().runtime.getURL(path);
}
