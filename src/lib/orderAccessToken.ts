// Shared by the browser and the server: how a customer's order access token
// is sent. Fetch requests use the header; plain links (receipt downloads)
// cannot set headers, so they use the query parameter.
export const ORDER_TOKEN_HEADER = "x-smartdine-order-token";
export const ORDER_TOKEN_QUERY = "orderToken";
