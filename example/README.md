# Example: Java objects in a FreeMarker template

A small Maven project whose template uses the classes `User`, `Address`, and `Order`.

1. Install [Language Support for Java by Red Hat](https://open-vsx.org/extension/redhat/java) or [Java by Oracle](https://marketplace.visualstudio.com/items?itemName=Oracle.oracle-java), and the FreeMarker extension.
2. Open this folder in VS Code (not the folder above it) and wait until the Java project is loaded.
3. Open [user.ftlh](src/main/resources/templates/user.ftlh). Its first lines declare the classes of `user` and `featured`, and the comment below them lists things to try.

To use the FreeMarker extension from this repository instead of an installed one, start VS Code from here with

```sh
code --extensionDevelopmentPath="$(cd .. && pwd)" "$PWD"
```

`mvn compile exec:java` renders the template to the console. It needs Java 17 or later.
