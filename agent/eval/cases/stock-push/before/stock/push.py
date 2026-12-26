from dataclasses import dataclass


@dataclass(frozen=True)
class StockItem:
    sku: str
    quantity: int


def push_stock(client, items: list[StockItem]) -> int:
    """Send every quantity to the shop and return the number of items sent."""
    for item in items:
        client.put(item.sku, item.quantity)
    return len(items)
