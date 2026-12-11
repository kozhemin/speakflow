FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3080
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node start.mjs server.mjs standalone.mjs speechkit.mjs speechkit.proto openrouter.mjs ./
COPY --chown=node:node public ./public
EXPOSE 3080
EXPOSE 3443
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD node -e "fetch('http://127.0.0.1:3080/api/'+(process.env.SPEAKFLOW_HOME_ASSISTANT==='1'?'watchdog':'health')).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "start.mjs"]
