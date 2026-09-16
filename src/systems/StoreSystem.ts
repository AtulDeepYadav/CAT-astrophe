const STORAGE_KEY = 'cat-kingdom:inventory';

export interface Inventory {
  catnip: number; // Used to undo the last drop
  laser_pointer: number; // Used to destroy a specific cat
}

export class StoreSystem {
  private inventory: Inventory;

  constructor() {
    this.inventory = StoreSystem.load();
  }

  get catnip(): number {
    return this.inventory.catnip;
  }

  get laserPointer(): number {
    return this.inventory.laser_pointer;
  }

  addCatnip(amount: number) {
    if (amount <= 0) return;
    this.inventory.catnip += amount;
    this.save();
  }

  addLaserPointer(amount: number) {
    if (amount <= 0) return;
    this.inventory.laser_pointer += amount;
    this.save();
  }

  useCatnip(): boolean {
    if (this.inventory.catnip <= 0) return false;
    this.inventory.catnip--;
    this.save();
    return true;
  }

  useLaserPointer(): boolean {
    if (this.inventory.laser_pointer <= 0) return false;
    this.inventory.laser_pointer--;
    this.save();
    return true;
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.inventory));
    } catch {
      // Ignored
    }
  }

  private static load(): Inventory {
    const defaultInv: Inventory = { catnip: 0, laser_pointer: 0 };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultInv;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.catnip === 'number' && typeof parsed.laser_pointer === 'number') {
        return {
          catnip: Math.max(0, parsed.catnip),
          laser_pointer: Math.max(0, parsed.laser_pointer),
        };
      }
      return defaultInv;
    } catch {
      return defaultInv;
    }
  }
}
