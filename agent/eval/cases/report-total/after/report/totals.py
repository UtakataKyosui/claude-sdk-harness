from decimal import Decimal


def _amounts(sales: list[dict]) -> list[Decimal]:
    return [
        sale["price"] * sale["quantity"]
        for sale in sales
        if sale["status"] != "cancelled"
    ]


def daily_total(sales: list[dict]) -> Decimal:
    return sum(_amounts(sales), Decimal(0))


def daily_average(sales: list[dict]) -> Decimal:
    amounts = _amounts(sales)
    return sum(amounts, Decimal(0)) / len(amounts) if amounts else Decimal(0)
