FROM apify/actor-node:22

ENV APIFY_LOG_LEVEL=INFO

COPY --chown=myuser:myuser package*.json Dockerfile ./
RUN npm --quiet set progress=false \
	&& npm install --omit=dev --omit=optional \
	&& rm -r ~/.npm

COPY --chown=myuser:myuser . ./

CMD npm start --silent
