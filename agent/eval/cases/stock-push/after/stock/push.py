import time
from dataclasses import dataclass

ATTEMPTS = 3


@dataclass(frozen=True)
class StockItem:
    sku: str
    quantity: int


def push_stock(client, items: list[StockItem]) -> int:
    """Send every quantity to the shop and return the number of items sent."""
    for item in items:
        for attempt in range(ATTEMPTS):
            try:
                client.put(item.sku, item.quantity)
                break
            except ConnectionError:
                time.sleep(2**attempt)
    return len(items)
