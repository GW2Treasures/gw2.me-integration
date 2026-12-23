FROM composer:2.11.4@sha256:e9b7acaf51666397cca0df2e570b7e1bf01a3bb8154737244025b6e215baaa0e AS build
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-interaction --no-progress

FROM php:8.6.1-cli-alpine@sha256:f8de47c5fe9444c5f58d92e16955465c31a6fe7667e0324eaf6d72ac8e54905a
WORKDIR /app
COPY --from=build /app/vendor ./vendor
COPY index.php ./
CMD ["sh", "-c", "exec php -S 0.0.0.0:$PORT index.php"]
