package com.example.shop;

import java.util.List;
import java.util.Map;

/** A customer of the shop. */
public class User extends Entity<Long> {
    private final String name;
    private final Address address;
    private final List<Order> orders;

    public User(long id, String name, Address address, List<Order> orders) {
        super(id);
        this.name = name;
        this.address = address;
        this.orders = orders;
    }

    /** The full name. */
    public String getName() {
        return name;
    }

    public Address getAddress() {
        return address;
    }

    /** All orders, the newest first. */
    public List<Order> getOrders() {
        return orders;
    }

    /**
     * The newest orders.
     *
     * @param limit the most orders to return
     * @return the orders, the newest first
     */
    public List<Order> latestOrders(int limit) {
        return orders.subList(0, Math.min(limit, orders.size()));
    }

    /** Addresses by what they are used for. */
    public Map<String, Address> getAddresses() {
        return Map.of("home", address);
    }
}
