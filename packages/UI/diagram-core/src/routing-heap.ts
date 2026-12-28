/**
 * Lightweight binary min-heap priority queue used by the A* orthogonal router
 * to keep open-set extraction O(log N) on dense multi-hundred-node diagrams.
 */
export class RoutingMinHeap<TItem> {
    private readonly items: TItem[] = [];

    public constructor(private readonly compare: (a: TItem, b: TItem) => number) {}

    public get Size(): number {
        return this.items.length;
    }

    public Push(item: TItem): void {
        this.items.push(item);
        this.siftUp(this.items.length - 1);
    }

    public Pop(): TItem | undefined {
        if (this.items.length === 0) return undefined;
        const top = this.items[0];
        const last = this.items.pop();
        if (this.items.length > 0 && last !== undefined) {
            this.items[0] = last;
            this.siftDown(0);
        }
        return top;
    }

    private siftUp(index: number): void {
        let cur = index;
        while (cur > 0) {
            const parent = (cur - 1) >> 1;
            const curItem = this.items[cur]!;
            const parentItem = this.items[parent]!;
            if (this.compare(curItem, parentItem) >= 0) break;
            this.items[cur] = parentItem;
            this.items[parent] = curItem;
            cur = parent;
        }
    }

    private siftDown(index: number): void {
        let cur = index;
        const len = this.items.length;
        while (true) {
            const left = cur * 2 + 1;
            const right = left + 1;
            let smallest = cur;
            if (left < len && this.compare(this.items[left]!, this.items[smallest]!) < 0) {
                smallest = left;
            }
            if (right < len && this.compare(this.items[right]!, this.items[smallest]!) < 0) {
                smallest = right;
            }
            if (smallest === cur) break;
            const tmp = this.items[cur]!;
            this.items[cur] = this.items[smallest]!;
            this.items[smallest] = tmp;
            cur = smallest;
        }
    }
}
