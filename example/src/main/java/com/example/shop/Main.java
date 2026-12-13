package com.example.shop;

import freemarker.template.Configuration;
import freemarker.template.Template;
import freemarker.template.TemplateExceptionHandler;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Renders templates/user.ftlh to the console. */
public class Main {

    public static void main(String[] args) throws Exception {
        // From 2.3.33 on, the components of a record are properties: address.city
        Configuration configuration = new Configuration(Configuration.VERSION_2_3_34);
        configuration.setClassLoaderForTemplateLoading(Main.class.getClassLoader(), "templates");
        configuration.setDefaultEncoding("UTF-8");
        configuration.setLocale(Locale.US);
        configuration.setTemplateExceptionHandler(TemplateExceptionHandler.RETHROW_HANDLER);

        List<Order> orders = List.of(
                new Order("A-3", new BigDecimal("19.90"), false),
                new Order("A-2", new BigDecimal("120.00"), true),
                new Order("A-1", new BigDecimal("5.50"), true));
        User user = new User(7, "Ada Example", new Address("1 Main Street", "Springfield"), orders);

        Template template = configuration.getTemplate("user.ftlh");
        Writer out = new OutputStreamWriter(System.out, StandardCharsets.UTF_8);
        template.process(Map.of("user", user, "featured", orders), out);
        out.flush();
    }
}
