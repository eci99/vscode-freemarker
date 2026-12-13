package com.example.shop;

import java.math.BigDecimal;

/** An order of a user. */
public class Order extends Entity<String> {
    private final BigDecimal total;
    private final boolean paid;

    public Order(String id, BigDecimal total, boolean paid) {
        super(id);
        this.total = total;
        this.paid = paid;
    }

    /** The price of all items. */
    public BigDecimal getTotal() {
        return total;
    }

    public boolean isPaid() {
        return paid;
    }
}
