package com.example.shop;

/** Where a user lives. */
public record Address(String street, String city) {

    /** The address on one line. */
    public String oneLine() {
        return street + ", " + city;
    }
}
