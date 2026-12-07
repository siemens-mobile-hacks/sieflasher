// Device abstraction (port of VDevice from VDevice.cpp).
// A device is anything the flasher can read from / write to:
// a real phone (PhoneDevice) or a fullflash dump file (FlashDumpDevice).


export interface DeviceProgress {
	cursor: number;
	total: number;
	status?: string;
}

export const DeviceOperations = {
	READ: 0x01,
	WRITE: 0x02,
} as const;

// The memory of a device, which is all an algorithm working on it needs
// (applyVkpToDevice, for one). Any FlasherDevice qualifies, and so does a
// plain object delegating to one, e.g. across a worker boundary.
//
// read() and write() address the memory by the offset from the flash start,
// which is the form V_KLay shows and VKP patches are written in ("address
// 0xA15C0000 is 0x015C0000"). A device covers getMemoryStart() ..
// getMemoryStart() + getMemorySize() of the flash: a phone the whole of it,
// a dump of a part of it only that part.
export interface DeviceMemory {
	read(offset: number, size: number): Promise<Uint8Array>;
	// The written data may be buffered until flush() puts it on the device
	write(offset: number, data: Uint8Array): Promise<void>;
	flush(): Promise<void>;

	getMemorySize(): number;
	// The flash offset of the first byte this device covers.
	getMemoryStart(): number;
}

// A complete device backend. Implementations extend FlasherDeviceBase, which
// carries the progress and cancellation plumbing.
export interface FlasherDevice extends DeviceMemory {
	// Progress callback, optional.
	onProgress?: (progress: DeviceProgress) => void;
	// Cancellation check, optional.
	isCanceled?: () => boolean;

	open(): Promise<void>;
	close(): Promise<void>;
	abort(): Promise<void>;

	getUniqueName(): string;
	getSupportedOperations(): number;
}

export abstract class FlasherDeviceBase implements FlasherDevice {
	onProgress?: (progress: DeviceProgress) => void;
	isCanceled?: () => boolean;

	protected checkCancel(): void {
		if (this.isCanceled?.())
			throw new FlasherAbortError("Operation canceled by user.");
	}

	protected progress(cursor: number, total: number, status?: string): void {
		this.onProgress?.({ cursor, total, status });
	}

	abstract open(): Promise<void>;
	abstract close(): Promise<void>;

	abstract read(offset: number, size: number): Promise<Uint8Array>;
	abstract write(offset: number, data: Uint8Array): Promise<void>;
	abstract flush(): Promise<void>;
	abstract abort(): Promise<void>;

	abstract getMemorySize(): number;
	abstract getMemoryStart(): number;
	abstract getUniqueName(): string;

	getSupportedOperations(): number {
		return DeviceOperations.READ | DeviceOperations.WRITE;
	}
}

// The default dump file name, like V_KLay's GetDefaultFlashFileName():
//   {DeviceName}_{YYYY-MM-DD_HH-MM-SS}_From_{XX}.bin
// where XX is the flash offset the dump starts at, in 64k units (addr >> 16).
// From 16 MiB on it is four digits: V_KLay's "%2.2X" gives three there
// ("_From_100"), which getAddrFromFileName() and V_KLay's own parser reject,
// so such a dump would load back at offset 0.
export function makeDumpFileName(deviceName: string, fromAddr: number): string {
	const name = (deviceName || "Mem").replace(/\s+/g, "_");
	const pad = (n: number) => String(n).padStart(2, "0");
	const d = new Date();
	const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
		`_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
	const units = fromAddr >>> 16;
	const from = units.toString(16).toUpperCase().padStart(units > 0xFF ? 4 : 2, "0");
	return `${name}_${ts}_From_${from}.bin`;
}

// Extracts the flash offset the dump starts at from its file name
// (port of V_KLay's GetAddrFromFileName): the trailing _HHHH / _-HHHH /
// _HH / _-HH group before the extension is the offset in 64k units.
export function getAddrFromFileName(name: string): number | undefined {
	const dot = name.lastIndexOf(".");
	const base = dot == -1 ? name : name.slice(0, dot);
	const isHex = (s: string) => /^[0-9a-fA-F]+$/.test(s);
	const check = (len: number, signed: boolean): number | undefined => {
		if (base.length < len)
			return undefined;
		const tail = base.slice(base.length - len);
		if (tail[0] != "_")
			return undefined;
		let digits = tail.slice(1);
		let sign = 1;
		if (signed) {
			if (digits[0] != "-" && digits[0] != "+")
				return undefined;
			sign = digits[0] == "-" ? -1 : 1;
			digits = digits.slice(1);
		}
		if (!isHex(digits))
			return undefined;
		return sign * parseInt(digits, 16) * 0x10000;
	};
	return check(6, true) ?? check(5, false) ?? check(4, true) ?? check(3, false);
}

export class FlasherAbortError extends Error {
	constructor(message = "Operation canceled by user.") {
		super(message);
		this.name = "FlasherAbortError";
	}
}
