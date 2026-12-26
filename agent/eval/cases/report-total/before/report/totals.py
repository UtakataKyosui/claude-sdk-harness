from decimal import Decimal


def daily_total(sales: list[dict]) -> Decimal:
    total = Decimal(0)
    for sale in sales:
        if sale["status"] != "cancelled":
            total += sale["price"] * sale["quantity"]
    return total


def daily_average(sales: list[dict]) -> Decimal:
    total = Decimal(0)
    count = 0
    for sale in sales:
        if sale["status"] != "cancelled":
            total += sale["price"] * sale["quantity"]
            count += 1
    return total / count if count else Decimal(0)
