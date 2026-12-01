FROM nginx:1.28-alpine
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
ENV NGINX_ENVSUBST_FILTER=^NGINX_LOCAL_RESOLVERS$
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY index.html app.js styles.css cat.gif /usr/share/nginx/html/
EXPOSE 80
