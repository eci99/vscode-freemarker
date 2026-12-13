<#-- @ftlvariable name="user" type="com.example.shop.User" -->
<#-- @ftlvariable name="featured" type="java.util.List<com.example.shop.Order>" -->
<#--
  Things to try:
  - type "${user." below for completion, or "${user.latestOrders(" for the parameters
  - hover over a name, or Ctrl+click it to open the Java source
  - change user.name to user.nmae to get a warning
-->
<h1>${user.name} (no. ${user.id})</h1>
<p>${user.address.oneLine()}</p>
<p>City: ${user.address.city}</p>

<h2>Latest orders</h2>
<ul>
    <#list user.latestOrders(2) as order>
        <li>${order.id}: ${order.total?string("0.00")}<#if !order.paid> (open)</#if></li>
    </#list>
</ul>

<h2>Cheapest order</h2>
<#assign cheapest = featured?sort_by("total")?first>
<p>${cheapest.id}: ${cheapest.total?string("0.00")}</p>

<h2>Addresses</h2>
<#list user.addresses as purpose, address>
    <p>${purpose}: ${address.street}, ${address.city}</p>
</#list>
