package com.example.shop;

/** Something with a key. */
public abstract class Entity<K> {
    private final K id;

    protected Entity(K id) {
        this.id = id;
    }

    /** The key, unique among the objects of its class. */
    public K getId() {
        return id;
    }
}
